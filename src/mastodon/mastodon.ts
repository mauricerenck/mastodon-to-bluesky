import type { Account, MastodonSettings, Status } from "./types.js";
import { logger } from "../logger.js";
import { compareProcessedPostMarkers, getProcessedPostMarker, type ProcessedPostMarker } from "../utils.js";

let settings: MastodonSettings | null = null;
let account: Account | null = null;

function loadSettings() {
    const url = process.env.MASTODON_INSTANCE;
    if (!url) throw new Error("MASTODON_INSTANCE environment variable is not set.");

    const username = process.env.MASTODON_USER;
    if (!username) throw new Error("MASTODON_USER environment variable is not set.");

    return {
        url,
        username
    } as MastodonSettings;
}

export const resetCache = () => {
    settings = null;
    account = null;
};

/**
 * Fetch the Mastodon statuses that are relevant for crossposting (own posts and replies to
 * own posts, without reblogs and ignored tags), newest first.
 *
 * Pages are loaded until the first relevant status that is already processed according to
 * `processedUntil`. That status is still returned, so the newest unprocessed reply can be
 * matched against its direct predecessor. Without a processed marker (first run) only the
 * first page is loaded.
 * @param processedUntil marker of the newest status that was already processed
 */
export const fetchNewToots = async (processedUntil?: ProcessedPostMarker) => {
    if (!settings) {
        settings = loadSettings();
    }

    if (!account) {
        account = await getAccountByUsername(settings.url, settings.username);
    }
    const accountId = account.id;

    const ignoredTags = process.env.IGNORE_TAGS
        ? process.env.IGNORE_TAGS.toLowerCase()
              .split(",")
              .map((tag) => tag.trim())
        : null;

    const isRelevant = (status: Status) => {
        // keep own posts and replies to own posts, filter replies to others and reblogs
        const isOwnPostOrSelfReply =
            ((status.in_reply_to_id === null && status.in_reply_to_account_id === null) ||
                (status.in_reply_to_id !== null && status.in_reply_to_account_id === accountId)) &&
            status.reblog === null;
        if (!isOwnPostOrSelfReply) {
            return false;
        }

        // filter tags set to be ignored
        if (!ignoredTags || ignoredTags.length === 0) {
            return true;
        }

        const statusTags = new Set(status.tags.map((tag) => tag.name.toLowerCase().trim()));
        return !ignoredTags.some((tag) => statusTags.has(tag));
    };

    const reachedProcessedStatus = (page: readonly Status[]) => {
        if (!processedUntil || (processedUntil.createdAt === 0 && processedUntil.id === null)) {
            return true;
        }

        return page.some(
            (status) =>
                isRelevant(status) && compareProcessedPostMarkers(getProcessedPostMarker(status), processedUntil) <= 0
        );
    };

    try {
        return (await getStatuses(settings.url, accountId, reachedProcessedStatus)).filter(isRelevant);
    } catch (error) {
        logger.error("Fetching Mastodon statuses failed", { username: settings.username, error });
        throw error;
    }
};

async function getAccountByUsername(instanceUrl: string, username: string) {
    const accountApiURL = `${instanceUrl}/api/v1/accounts/lookup?acct=${username}`;
    const response = await fetch(accountApiURL);
    if (!response.ok) {
        throw new Error(`Failed to fetch account for ${username}: ${response.status} ${response.statusText}`);
    }
    return (await response.json()) as Account;
}

async function getStatuses(
    instanceUrl: string,
    accountId: string,
    isLastNeededPage: (page: readonly Status[]) => boolean
) {
    const allStatuses: Status[] = [];
    let nextUrl: string | null = `${instanceUrl}/api/v1/accounts/${accountId}/statuses`;
    let pageCount = 0;
    const maxPages = 20;

    while (nextUrl && pageCount < maxPages) {
        const response = await fetch(nextUrl);
        if (!response.ok) {
            throw new Error(
                `Failed to fetch statuses for account ${accountId}: ${response.status} ${response.statusText}`
            );
        }

        const page = (await response.json()) as Status[];
        allStatuses.push(...page);

        pageCount += 1;
        if (isLastNeededPage(page)) {
            nextUrl = null;
            break;
        }

        const linkHeader = typeof response.headers?.get === "function" ? response.headers.get("link") : null;
        nextUrl = getNextPageUrl(linkHeader);
    }

    if (pageCount >= maxPages && nextUrl) {
        logger.warn("Reached Mastodon pagination page limit", { accountId, maxPages });
    }

    return allStatuses;
}

function getNextPageUrl(linkHeader: string | null): string | null {
    if (!linkHeader) {
        return null;
    }

    const segments = linkHeader.split(",");
    for (const segment of segments) {
        const [urlPart, relPart] = segment.split(";").map((part) => part.trim());
        if (!urlPart || !relPart) {
            continue;
        }

        if (relPart !== 'rel="next"') {
            continue;
        }

        if (!urlPart.startsWith("<") || !urlPart.endsWith(">")) {
            continue;
        }

        return urlPart.slice(1, -1);
    }

    return null;
}
