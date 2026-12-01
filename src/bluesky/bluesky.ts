import { RichText, AtpAgent } from "@atproto/api";
import { getIntegerEnv } from "../config.js";
import { logger } from "../logger.js";
import type { Attachment } from "../mastodon/types.js";
import { sanitizeHtml, splitText, urlToUint8Array } from "../utils.js";
import type { BlueskyPostProgress, BlueskyPostReference, BlueskyThreadReference, BlueSkySettings } from "./types.js";

let settings: BlueSkySettings = null!;
let agent: AtpAgent = null!;
type BlueskyMessage = Awaited<ReturnType<typeof createBlueskyMessage>> & { reply?: BlueskyThreadReference };

export const resetCache = () => {
    settings = null!;
    agent = null!;
};

export const login = async () => {
    if (!settings) {
        settings = loadSettings();
    }

    if (agent) {
        return agent;
    }

    const { url, handle, password } = settings;
    agent = await loginInternal(url, handle, password);
};

function loadSettings() {
    const url = process.env.BLUESKY_ENDPOINT;
    if (!url) throw new Error("BLUESKY_ENDPOINT not set");

    const handle = process.env.BLUESKY_HANDLE;
    if (!handle) throw new Error("BLUESKY_HANDLE");

    const password = process.env.BLUESKY_PASSWORD;
    if (!password) throw new Error("BLUESKY_PASSWORD");

    const maxPostLength = getIntegerEnv("BLUESKY_MAX_POST_LENGTH", {
        defaultValue: 300,
        min: 50,
        max: 3000
    });

    return {
        url,
        handle,
        password,
        maxPostLength
    } as BlueSkySettings;
}

export type BlueskyPostOptions = {
    /** Progress of an earlier, partially published attempt of the same message. */
    resumeFrom?: BlueskyPostProgress;
    /** Called after every published part so callers can persist the progress. */
    onProgress?: (progress: BlueskyPostProgress) => Promise<void> | void;
};

export const post = async (
    message: string,
    attachments: readonly Attachment[],
    blueskyThread?: BlueskyThreadReference,
    options: BlueskyPostOptions = {}
): Promise<BlueskyThreadReference> => {
    const { resumeFrom, onProgress } = options;
    const messageParts = splitText(sanitizeHtml(message), settings.maxPostLength);
    const startIndex = resumeFrom ? Math.min(resumeFrom.completedParts, messageParts.length) : 0;

    // Reference of the last published part of this message (if any).
    let current: BlueskyThreadReference | undefined = resumeFrom
        ? { root: resumeFrom.root, parent: resumeFrom.parent }
        : undefined;

    // Images belong to the first part only; skip the upload when it was already published.
    const uploadedImages = startIndex === 0 ? await uploadImages(attachments) : [];

    for (let index = startIndex; index < messageParts.length; index++) {
        const partMessage: BlueskyMessage = await createBlueskyMessage(messageParts[index]);
        const replyTo = current ?? blueskyThread;
        if (replyTo) {
            partMessage.reply = { root: replyTo.root, parent: replyTo.parent };
        }

        const embedPart =
            index === 0 && uploadedImages.length > 0
                ? {
                      embed: {
                          images: uploadedImages.map((image) => ({
                              alt: image.altText,
                              image: image.blob
                          })),
                          $type: "app.bsky.embed.images"
                      }
                  }
                : {};

        const response = await agent.post({
            ...partMessage,
            ...embedPart
        });
        const postReference: BlueskyPostReference = { uri: response.uri, cid: response.cid };

        current = {
            root: replyTo?.root ?? postReference,
            parent: postReference
        };

        await onProgress?.({ ...current, completedParts: index + 1 });
    }

    if (!current) {
        throw new Error("Bluesky post produced no message parts");
    }

    return current;
};

async function loginInternal(url: string, handle: string, password: string): Promise<AtpAgent> {
    const agent = new AtpAgent({ service: url });

    try {
        const response = await agent.login({
            identifier: handle,
            password: password
        });
        if (!response.success) throw new Error("login failed");

        logger.info("Successfully logged in to Bluesky", { handle });
        return agent;
    } catch (error) {
        logger.error("Login to Bluesky failed", { handle, error });
        throw error;
    }
}

async function uploadImages(attachments: readonly Attachment[]) {
    const images = attachments.filter((attachment) => attachment.type === "image");
    const uploadedImages = [] as Attachment[];

    for (const image of images) {
        if (!image.mimeType) {
            logger.warn("Skipping image upload without mime-type", { url: image.url });
            continue;
        }

        try {
            const imageContent = await urlToUint8Array(image.url);
            const { success, data } = await agent.uploadBlob(imageContent, { encoding: image.mimeType });

            if (!success) {
                continue;
            }

            uploadedImages.push({
                ...image,
                blob: data.blob
            });
        } catch (err) {
            logger.error("Image upload failed", { url: image.url, error: err });
        }
    }

    return uploadedImages;
}

async function createBlueskyMessage(text: string) {
    const richText = new RichText({ text });
    await richText.detectFacets(agent);

    return {
        text: richText.text,
        facets: richText.facets
    };
}
