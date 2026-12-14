import "dotenv/config";
import * as bluesky from "./bluesky/index.js";
import * as mastodon from "./mastodon/index.js";
import { getIntegerEnv } from "./config.js";
import { logger } from "./logger.js";
import { buildConsecutiveThreadPlan, type ThreadedStatus } from "./threading.js";
import type { Status } from "./mastodon/types.js";
import type { BlueskyThreadReference } from "./bluesky/types.js";
import type { BlueskyThreadState, ProcessedPostMarker } from "./utils.js";
import {
    compareProcessedPostMarkers,
    getProcessedPostMarker,
    loadAttachments,
    loadLastProcessedMarker,
    loadThreadState,
    saveLastProcessedMarker,
    saveThreadState
} from "./utils.js";

const intervalMinutes = getIntegerEnv("INTERVAL_MINUTES", {
    defaultValue: 5,
    min: 1,
    max: 1440
});
const maxPostAttempts = getIntegerEnv("MAX_POST_ATTEMPTS", {
    defaultValue: 5,
    min: 1,
    max: 100
});
logger.info("Configured polling interval", { intervalMinutes, maxPostAttempts });

// Failed attempts per Mastodon status ID. Kept in memory: a restart grants fresh attempts.
const failedAttempts = new Map<string, number>();

// The persisted state is loaded once and then kept in memory. The in-memory copy stays
// authoritative when writing it to disk fails, so a failed write can't cause duplicate posts
// while the process keeps running. Failed writes are retried in the next cycle.
let lastProcessedMarkerCache: ProcessedPostMarker | null = null;
let threadStateCache: BlueskyThreadState | null = null;
let markerNeedsPersist = false;
let threadStateNeedsPersist = false;

async function persistLastProcessedMarker(marker: ProcessedPostMarker) {
    lastProcessedMarkerCache = marker;
    try {
        await saveLastProcessedMarker(marker);
        markerNeedsPersist = false;
        logger.info("Persisted new last processed post marker", { lastProcessedMarker: marker });
    } catch {
        // saveLastProcessedMarker already logged the error
        markerNeedsPersist = true;
        logger.warn("Keeping last processed post marker in memory, persisting is retried in the next cycle", {
            lastProcessedMarker: marker
        });
    }
}

async function persistThreadState(threadState: BlueskyThreadState) {
    try {
        await saveThreadState(threadState);
        threadStateNeedsPersist = false;
    } catch {
        // saveThreadState already logged the error
        threadStateNeedsPersist = true;
        logger.warn("Keeping thread state in memory, persisting is retried in the next cycle");
    }
}

async function main() {
    try {
        if (lastProcessedMarkerCache === null) {
            lastProcessedMarkerCache = await loadLastProcessedMarker();
        } else if (markerNeedsPersist) {
            await persistLastProcessedMarker(lastProcessedMarkerCache);
        }
        const lastProcessedMarker = lastProcessedMarkerCache;
        logger.info("Loaded last processed post marker", { lastProcessedMarker });

        const statuses = await mastodon.fetchNewToots(lastProcessedMarker);
        logger.info("Fetched Mastodon statuses", { count: statuses.length });

        if (threadStateCache === null) {
            threadStateCache = await loadThreadState();
        } else if (threadStateNeedsPersist) {
            await persistThreadState(threadStateCache);
        }
        const threadState = threadStateCache;
        const threadPlan = buildConsecutiveThreadPlan(statuses);

        let newestMarker: ProcessedPostMarker = { createdAt: 0, id: null };
        for (const status of statuses) {
            const currentMarker = getProcessedPostMarker(status);
            if (compareProcessedPostMarkers(currentMarker, newestMarker) > 0) {
                newestMarker = currentMarker;
            }
        }

        if (lastProcessedMarker.createdAt === 0 && lastProcessedMarker.id === null) {
            if (newestMarker.createdAt > 0) {
                await persistLastProcessedMarker(newestMarker);
            }
            return;
        }

        logSkippedReplies(statuses, threadPlan, lastProcessedMarker);

        let lastSuccessfulMarker = lastProcessedMarker;
        let processingFailed = false;

        for (const { status, continuesThread } of threadPlan) {
            const currentMarker = getProcessedPostMarker(status);
            logger.debug("Evaluating status", {
                statusId: status.id,
                createdAt: status.created_at,
                currentMarker
            });

            if (compareProcessedPostMarkers(currentMarker, lastProcessedMarker) <= 0) {
                continue;
            }

            const existingEntry = threadState[status.id];
            if (existingEntry && existingEntry.completedParts === undefined) {
                if (compareProcessedPostMarkers(currentMarker, lastSuccessfulMarker) > 0) {
                    lastSuccessfulMarker = currentMarker;
                }
                continue;
            }

            let threadReference: BlueskyThreadReference | undefined;
            if (continuesThread) {
                const parentStatusId = status.in_reply_to_id;
                const parentEntry = parentStatusId ? threadState[parentStatusId] : undefined;

                if (parentEntry) {
                    threadReference = { root: parentEntry.root, parent: parentEntry.parent };
                } else {
                    // Without a known Bluesky parent the reply cannot be linked. Post it as a new
                    // thread instead of blocking every following status.
                    logger.warn("Bluesky thread parent is unavailable, posting status as a new thread", {
                        statusId: status.id,
                        parentStatusId
                    });
                }
            }

            const resumeFrom = existingEntry?.completedParts
                ? {
                      root: existingEntry.root,
                      parent: existingEntry.parent,
                      completedParts: existingEntry.completedParts,
                      ...(existingEntry.parts ? { parts: existingEntry.parts } : {})
                  }
                : undefined;

            try {
                logger.info("Posting status to Bluesky", {
                    statusId: status.id,
                    createdAt: status.created_at,
                    ...(resumeFrom ? { resumeAfterPart: resumeFrom.completedParts } : {})
                });

                const attachments = await loadAttachments(status);
                const postResult = await bluesky.post(status.content, attachments, threadReference, {
                    resumeFrom,
                    onProgress: async (progress) => {
                        // Record every published part so a retry continues instead of duplicating it.
                        threadState[status.id] = progress;
                        await persistThreadState(threadState);
                    }
                });

                threadState[status.id] = { root: postResult.root, parent: postResult.parent };
                await persistThreadState(threadState);
                failedAttempts.delete(status.id);
                if (compareProcessedPostMarkers(currentMarker, lastSuccessfulMarker) > 0) {
                    lastSuccessfulMarker = currentMarker;
                }
            } catch (error) {
                const attempts = (failedAttempts.get(status.id) ?? 0) + 1;

                if (attempts >= maxPostAttempts) {
                    logger.error("Posting to Bluesky failed repeatedly, skipping status", {
                        statusId: status.id,
                        createdAt: status.created_at,
                        attempts,
                        error
                    });
                    failedAttempts.delete(status.id);

                    // A partially published message is finished as it is: replies are attached
                    // to its last published part and the partial progress is dropped.
                    const partialEntry = threadState[status.id];
                    if (partialEntry?.completedParts !== undefined) {
                        threadState[status.id] = { root: partialEntry.root, parent: partialEntry.parent };
                        await persistThreadState(threadState);
                    }

                    if (compareProcessedPostMarkers(currentMarker, lastSuccessfulMarker) > 0) {
                        lastSuccessfulMarker = currentMarker;
                    }
                    continue;
                }

                failedAttempts.set(status.id, attempts);
                logger.error("Posting to Bluesky failed, will retry in the next cycle", {
                    statusId: status.id,
                    createdAt: status.created_at,
                    currentMarker,
                    attempts,
                    maxPostAttempts,
                    error
                });
                processingFailed = true;
                break;
            }
        }

        const targetMarker =
            processingFailed || compareProcessedPostMarkers(lastSuccessfulMarker, newestMarker) >= 0
                ? lastSuccessfulMarker
                : newestMarker;
        if (compareProcessedPostMarkers(targetMarker, lastProcessedMarker) > 0) {
            await persistLastProcessedMarker(targetMarker);
        }
    } catch (error) {
        logger.error("Main processing cycle failed", { error });
    }
}

/**
 * Replies that don't directly follow their parent status are not crossposted. Log the new
 * ones so it is visible why they are missing on Bluesky.
 */
function logSkippedReplies(
    statuses: readonly Status[],
    threadPlan: readonly ThreadedStatus[],
    lastProcessedMarker: ProcessedPostMarker
) {
    const plannedStatusIds = new Set(threadPlan.map(({ status }) => status.id));
    for (const status of statuses) {
        if (
            status.in_reply_to_id !== null &&
            !plannedStatusIds.has(status.id) &&
            compareProcessedPostMarkers(getProcessedPostMarker(status), lastProcessedMarker) > 0
        ) {
            logger.info("Skipping reply that does not directly follow its parent status", {
                statusId: status.id,
                parentStatusId: status.in_reply_to_id
            });
        }
    }
}

(async () => {
    let isMainRunInProgress = false;

    try {
        await bluesky.login();
        await main();

        setInterval(
            async () => {
                if (isMainRunInProgress) {
                    logger.warn("Skipping polling tick because previous cycle is still running");
                    return;
                }

                isMainRunInProgress = true;
                try {
                    await main();
                } finally {
                    isMainRunInProgress = false;
                }
            },
            intervalMinutes * 60 * 1000
        );
    } catch (error) {
        logger.error("Application startup failed", { error });
    }
})();
