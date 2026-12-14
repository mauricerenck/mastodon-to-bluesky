import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Status } from "./mastodon/types.js";

// --- Mock functions ---
const mockLogin = vi.fn();
const mockPost = vi.fn();
const mockFetchNewToots = vi.fn();
const mockLoadLastProcessedMarker = vi.fn();
const mockSaveLastProcessedMarker = vi.fn();
const mockLoadThreadState = vi.fn();
const mockSaveThreadState = vi.fn();
const mockLoadAttachments = vi.fn();

vi.mock("dotenv/config", () => ({}));

vi.mock("./bluesky/index.js", () => ({
    login: (...args: unknown[]) => mockLogin(...args),
    post: (...args: unknown[]) => mockPost(...args)
}));

vi.mock("./mastodon/index.js", () => ({
    fetchNewToots: (...args: unknown[]) => mockFetchNewToots(...args)
}));

vi.mock("./utils.js", () => ({
    compareProcessedPostMarkers: (
        left: { createdAt: number; id: string | null },
        right: { createdAt: number; id: string | null }
    ) => {
        if (left.createdAt !== right.createdAt) {
            return left.createdAt < right.createdAt ? -1 : 1;
        }
        if (left.id === right.id) {
            return 0;
        }
        if (left.id === null) {
            return 1;
        }
        if (right.id === null) {
            return -1;
        }
        return left.id < right.id ? -1 : 1;
    },
    getProcessedPostMarker: (status: { created_at: string; id: string }) => ({
        createdAt: new Date(status.created_at).getTime(),
        id: status.id
    }),
    loadLastProcessedMarker: (...args: unknown[]) => mockLoadLastProcessedMarker(...args),
    saveLastProcessedMarker: (...args: unknown[]) => mockSaveLastProcessedMarker(...args),
    loadThreadState: (...args: unknown[]) => mockLoadThreadState(...args),
    saveThreadState: (...args: unknown[]) => mockSaveThreadState(...args),
    loadAttachments: (...args: unknown[]) => mockLoadAttachments(...args)
}));

const flushPromises = () => new Promise((resolve) => setTimeout(resolve, 0));

const makeProcessedMarker = (createdAt: number, id: string | null = null) => ({ createdAt, id });

function makeStatus(overrides: Partial<Status> = {}): Status {
    return {
        id: "1",
        created_at: "2026-04-01T12:00:00.000Z",
        in_reply_to_id: null,
        in_reply_to_account_id: null,
        sensitive: false,
        spoiler_text: "",
        visibility: "public",
        uri: "https://mastodon.example/statuses/1",
        url: "https://mastodon.example/@user/1",
        replies_count: 0,
        reblogs_count: 0,
        favourites_count: 0,
        content: "Hello World",
        reblog: null,
        account: {
            id: "1",
            username: "user",
            acct: "user",
            display_name: "User",
            url: "https://mastodon.example/@user",
            avatar: "",
            header: "",
            note: "",
            followers_count: 0,
            following_count: 0,
            statuses_count: 0,
            last_status_at: "2026-04-01",
            emojis: []
        },
        media_attachments: [],
        mentions: [],
        tags: [],
        emojis: [],
        ...overrides
    };
}

describe("main", () => {
    let setIntervalSpy: ReturnType<typeof vi.spyOn>;
    let intervalCallback: Function | null;

    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();

        intervalCallback = null;
        setIntervalSpy = vi.spyOn(global, "setInterval").mockImplementation(((fn: Function) => {
            intervalCallback = fn;
            return 0 as unknown as NodeJS.Timeout;
        }) as unknown as typeof setInterval);

        mockLogin.mockResolvedValue(undefined);
        mockFetchNewToots.mockResolvedValue([]);
        mockLoadLastProcessedMarker.mockResolvedValue(makeProcessedMarker(0));
        mockSaveLastProcessedMarker.mockResolvedValue(undefined);
        mockLoadThreadState.mockResolvedValue({});
        mockSaveThreadState.mockResolvedValue(undefined);
        mockLoadAttachments.mockResolvedValue([]);
        mockPost.mockResolvedValue({
            root: { uri: "at://did:plc:abc/app.bsky.feed.post/1", cid: "cid-1" },
            parent: { uri: "at://did:plc:abc/app.bsky.feed.post/1", cid: "cid-1" }
        });

        vi.stubEnv("INTERVAL_MINUTES", "5");
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        setIntervalSpy.mockRestore();
    });

    async function importMain() {
        await import("./main.js");
        await flushPromises();
    }

    // ── Startup ──────────────────────────────────────────────────────

    describe("startup", () => {
        it("should login to bluesky", async () => {
            await importMain();
            expect(mockLogin).toHaveBeenCalledTimes(1);
        });

        it("should fetch new toots after login", async () => {
            await importMain();
            expect(mockFetchNewToots).toHaveBeenCalledTimes(1);
        });

        it("should load last processed post ID", async () => {
            await importMain();
            expect(mockLoadLastProcessedMarker).toHaveBeenCalledTimes(1);
        });

        it("should set up interval with configured minutes", async () => {
            vi.stubEnv("INTERVAL_MINUTES", "10");
            await importMain();
            expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 10 * 60 * 1000);
        });

        it("should default to 5 minutes interval when env var is not set", async () => {
            delete process.env.INTERVAL_MINUTES;
            await importMain();
            expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 5 * 60 * 1000);
        });

        it("should fail module import when INTERVAL_MINUTES is invalid", async () => {
            vi.stubEnv("INTERVAL_MINUTES", "invalid");

            await expect(import("./main.js")).rejects.toThrow("INTERVAL_MINUTES must be an integer.");
        });
    });

    // ── Post processing ──────────────────────────────────────────────

    describe("post processing", () => {
        it("should not post when there are no statuses", async () => {
            mockFetchNewToots.mockResolvedValue([]);
            mockLoadLastProcessedMarker.mockResolvedValue(makeProcessedMarker(1000));

            await importMain();

            expect(mockPost).not.toHaveBeenCalled();
        });

        it("should not post on first run (lastProcessedPostId is 0)", async () => {
            mockFetchNewToots.mockResolvedValue([makeStatus({ created_at: "2026-04-02T12:00:00.000Z" })]);
            mockLoadLastProcessedMarker.mockResolvedValue(makeProcessedMarker(0));

            await importMain();

            expect(mockPost).not.toHaveBeenCalled();
        });

        it("should save lastProcessedPostId on first run", async () => {
            mockFetchNewToots.mockResolvedValue([makeStatus({ created_at: "2026-04-02T12:00:00.000Z" })]);
            mockLoadLastProcessedMarker.mockResolvedValue(makeProcessedMarker(0));

            await importMain();

            expect(mockSaveLastProcessedMarker).toHaveBeenCalledWith(
                makeProcessedMarker(new Date("2026-04-02T12:00:00.000Z").getTime(), "1")
            );
        });

        it("should post new statuses to bluesky", async () => {
            const status = makeStatus({
                created_at: "2026-04-02T12:00:00.000Z",
                content: "Hello Bluesky!"
            });
            mockLoadLastProcessedMarker.mockResolvedValue(
                makeProcessedMarker(new Date("2026-04-01T00:00:00.000Z").getTime())
            );
            mockFetchNewToots.mockResolvedValue([status]);
            mockLoadAttachments.mockResolvedValue([]);

            await importMain();

            expect(mockPost).toHaveBeenCalledWith("Hello Bluesky!", [], undefined, expect.any(Object));
        });

        it("should not post statuses older than lastProcessedPostId", async () => {
            const oldStatus = makeStatus({
                created_at: "2026-03-01T12:00:00.000Z",
                content: "Old post"
            });
            mockLoadLastProcessedMarker.mockResolvedValue(
                makeProcessedMarker(new Date("2026-04-01T00:00:00.000Z").getTime())
            );
            mockFetchNewToots.mockResolvedValue([oldStatus]);

            await importMain();

            expect(mockPost).not.toHaveBeenCalled();
        });

        it("should process statuses in chronological order (reversed)", async () => {
            const newer = makeStatus({
                id: "2",
                created_at: "2026-04-02T14:00:00.000Z",
                content: "Second"
            });
            const older = makeStatus({
                id: "1",
                created_at: "2026-04-02T12:00:00.000Z",
                content: "First"
            });
            mockLoadLastProcessedMarker.mockResolvedValue(
                makeProcessedMarker(new Date("2026-04-01T00:00:00.000Z").getTime())
            );
            // API returns newest first
            mockFetchNewToots.mockResolvedValue([newer, older]);
            mockLoadAttachments.mockResolvedValue([]);

            await importMain();

            expect(mockPost).toHaveBeenCalledTimes(2);
            expect(mockPost).toHaveBeenNthCalledWith(1, "First", [], undefined, expect.any(Object));
            expect(mockPost).toHaveBeenNthCalledWith(2, "Second", [], undefined, expect.any(Object));
        });

        it("should pass attachments to bluesky post", async () => {
            const status = makeStatus({
                created_at: "2026-04-02T12:00:00.000Z",
                content: "Post with image"
            });
            mockLoadLastProcessedMarker.mockResolvedValue(
                makeProcessedMarker(new Date("2026-04-01T00:00:00.000Z").getTime())
            );
            mockFetchNewToots.mockResolvedValue([status]);

            const attachments = [
                { url: "https://example.com/img.jpg", altText: "Photo", type: "image", mimeType: "image/jpeg" }
            ];
            mockLoadAttachments.mockResolvedValue(attachments);

            await importMain();

            expect(mockLoadAttachments).toHaveBeenCalledWith(status);
            expect(mockPost).toHaveBeenCalledWith("Post with image", attachments, undefined, expect.any(Object));
        });

        it("should save the newest timestamp as lastProcessedPostId", async () => {
            const newer = makeStatus({ created_at: "2026-04-02T14:00:00.000Z" });
            const older = makeStatus({ created_at: "2026-04-02T12:00:00.000Z" });
            mockLoadLastProcessedMarker.mockResolvedValue(
                makeProcessedMarker(new Date("2026-04-01T00:00:00.000Z").getTime())
            );
            mockFetchNewToots.mockResolvedValue([newer, older]);
            mockLoadAttachments.mockResolvedValue([]);

            await importMain();

            expect(mockSaveLastProcessedMarker).toHaveBeenCalledWith(
                makeProcessedMarker(new Date("2026-04-02T14:00:00.000Z").getTime(), "1")
            );
        });

        it("should not update newTimestampId when a later status has an equal or older timestamp", async () => {
            const status1 = makeStatus({
                id: "1",
                created_at: "2026-04-02T14:00:00.000Z",
                content: "First"
            });
            const status2 = makeStatus({
                id: "2",
                created_at: "2026-04-02T12:00:00.000Z",
                content: "Second"
            });
            mockLoadLastProcessedMarker.mockResolvedValue(
                makeProcessedMarker(new Date("2026-04-01T00:00:00.000Z").getTime())
            );
            // After reverse: status2 (12:00) first, then status1 (14:00)
            // Then add a third with same timestamp as status1 to trigger the false branch
            const status3 = makeStatus({
                id: "3",
                created_at: "2026-04-02T14:00:00.000Z",
                content: "Third"
            });
            mockFetchNewToots.mockResolvedValue([status1, status3, status2]);
            mockLoadAttachments.mockResolvedValue([]);

            await importMain();

            // The newest timestamp should still be 14:00
            expect(mockSaveLastProcessedMarker).toHaveBeenCalledWith(
                makeProcessedMarker(new Date("2026-04-02T14:00:00.000Z").getTime(), "3")
            );
        });

        it("should not save lastProcessedPostId when no statuses returned", async () => {
            mockFetchNewToots.mockResolvedValue([]);

            await importMain();

            expect(mockSaveLastProcessedMarker).not.toHaveBeenCalled();
        });
    });

    // ── Error handling ───────────────────────────────────────────────

    describe("error handling", () => {
        it("should not fetch toots when login fails", async () => {
            const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
            mockLogin.mockRejectedValue(new Error("login failed"));

            await importMain();

            expect(mockFetchNewToots).not.toHaveBeenCalled();
            consoleSpy.mockRestore();
        });

        it("should not save lastProcessedPostId when fetchNewToots fails", async () => {
            const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
            mockFetchNewToots.mockRejectedValue(new Error("fetch error"));

            await importMain();

            expect(mockSaveLastProcessedMarker).not.toHaveBeenCalled();
            consoleSpy.mockRestore();
        });

        it("should stop processing after a failed status and keep it retryable", async () => {
            const status1 = makeStatus({
                id: "1",
                created_at: "2026-04-02T12:00:00.000Z",
                content: "First"
            });
            const status2 = makeStatus({
                id: "2",
                created_at: "2026-04-02T14:00:00.000Z",
                content: "Second"
            });
            mockLoadLastProcessedMarker.mockResolvedValue(
                makeProcessedMarker(new Date("2026-04-01T00:00:00.000Z").getTime())
            );
            // reversed in code: status1 processed first, then status2
            mockFetchNewToots.mockResolvedValue([status2, status1]);
            mockLoadAttachments.mockRejectedValueOnce(new Error("attachment error")).mockResolvedValueOnce([]);

            const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

            await importMain();

            expect(mockPost).not.toHaveBeenCalled();
            expect(mockSaveLastProcessedMarker).not.toHaveBeenCalled();
            consoleSpy.mockRestore();
        });

        it("should post consecutive self replies as a bluesky thread", async () => {
            const root = makeStatus({
                id: "1",
                created_at: "2026-04-02T12:00:00.000Z",
                content: "Root post",
                in_reply_to_id: null
            });
            const reply = makeStatus({
                id: "2",
                created_at: "2026-04-02T12:05:00.000Z",
                content: "Reply post",
                in_reply_to_id: "1"
            });
            mockLoadLastProcessedMarker.mockResolvedValue(
                makeProcessedMarker(new Date("2026-04-01T00:00:00.000Z").getTime())
            );
            // API returns newest first
            mockFetchNewToots.mockResolvedValue([reply, root]);
            mockLoadAttachments.mockResolvedValue([]);

            const rootRef = { uri: "at://did:plc:abc/app.bsky.feed.post/root", cid: "cid-root" };
            const replyRef = { uri: "at://did:plc:abc/app.bsky.feed.post/reply", cid: "cid-reply" };
            const rootThread = { root: rootRef, parent: rootRef };
            const replyThread = { root: rootRef, parent: replyRef };
            mockPost.mockResolvedValueOnce(rootThread).mockResolvedValueOnce(replyThread);

            await importMain();

            expect(mockPost).toHaveBeenCalledTimes(2);
            expect(mockPost).toHaveBeenNthCalledWith(1, "Root post", [], undefined, expect.any(Object));
            expect(mockPost).toHaveBeenNthCalledWith(2, "Reply post", [], rootThread, expect.any(Object));
        });

        it("should not save lastProcessedPostId when loadAttachments fails", async () => {
            const status = makeStatus({
                created_at: "2026-04-02T12:00:00.000Z",
                content: "Failed post"
            });
            mockLoadLastProcessedMarker.mockResolvedValue(
                makeProcessedMarker(new Date("2026-04-01T00:00:00.000Z").getTime())
            );
            mockFetchNewToots.mockResolvedValue([status]);
            mockLoadAttachments.mockRejectedValue(new Error("attachment error"));

            const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

            await importMain();

            expect(mockSaveLastProcessedMarker).not.toHaveBeenCalled();
            consoleSpy.mockRestore();
        });

        it("should continue a thread across polling cycles", async () => {
            const root = makeStatus({
                id: "1",
                created_at: "2026-04-02T12:00:00.000Z",
                content: "Root post"
            });
            const reply = makeStatus({
                id: "2",
                created_at: "2026-04-02T12:05:00.000Z",
                content: "Reply post",
                in_reply_to_id: "1"
            });
            const previousTimestamp = new Date("2026-04-01T00:00:00.000Z").getTime();
            const rootTimestamp = new Date(root.created_at).getTime();
            mockLoadLastProcessedMarker.mockResolvedValue(makeProcessedMarker(previousTimestamp));
            mockFetchNewToots.mockResolvedValueOnce([root]).mockResolvedValueOnce([reply, root]);

            const rootThread = {
                root: { uri: "at://root", cid: "cid-root" },
                parent: { uri: "at://root", cid: "cid-root" }
            };
            const replyThread = {
                root: rootThread.root,
                parent: { uri: "at://reply", cid: "cid-reply" }
            };
            mockPost.mockResolvedValueOnce(rootThread).mockResolvedValueOnce(replyThread);

            await importMain();
            await (intervalCallback as () => Promise<void>)();

            expect(mockPost).toHaveBeenCalledTimes(2);
            expect(mockPost).toHaveBeenNthCalledWith(2, "Reply post", [], rootThread, expect.any(Object));
            // the state of the first cycle is kept in memory and passed on to the next fetch
            expect(mockLoadLastProcessedMarker).toHaveBeenCalledTimes(1);
            expect(mockLoadThreadState).toHaveBeenCalledTimes(1);
            expect(mockFetchNewToots).toHaveBeenLastCalledWith(makeProcessedMarker(rootTimestamp, "1"));
        });
    });

    // ── Robustness ───────────────────────────────────────────────────

    describe("robustness", () => {
        const previousMarker = () => makeProcessedMarker(new Date("2026-04-01T00:00:00.000Z").getTime());

        it("should post a reply as a new thread when its bluesky parent is unknown", async () => {
            const parent = makeStatus({ id: "1", created_at: "2026-03-31T12:00:00.000Z", content: "Old root" });
            const reply = makeStatus({
                id: "2",
                created_at: "2026-04-02T12:00:00.000Z",
                content: "Reply to old root",
                in_reply_to_id: "1"
            });
            const next = makeStatus({ id: "3", created_at: "2026-04-02T13:00:00.000Z", content: "Next" });
            mockLoadLastProcessedMarker.mockResolvedValue(previousMarker());
            mockFetchNewToots.mockResolvedValue([next, reply, parent]);
            vi.spyOn(console, "warn").mockImplementation(() => {});

            await importMain();

            expect(mockPost).toHaveBeenCalledTimes(2);
            expect(mockPost).toHaveBeenNthCalledWith(1, "Reply to old root", [], undefined, expect.any(Object));
            expect(mockPost).toHaveBeenNthCalledWith(2, "Next", [], undefined, expect.any(Object));
            expect(mockSaveLastProcessedMarker).toHaveBeenCalledWith(
                makeProcessedMarker(new Date(next.created_at).getTime(), "3")
            );
        });

        it("should skip a status after MAX_POST_ATTEMPTS failed attempts", async () => {
            vi.stubEnv("MAX_POST_ATTEMPTS", "2");
            const failing = makeStatus({ id: "1", created_at: "2026-04-02T12:00:00.000Z", content: "Broken" });
            const next = makeStatus({ id: "2", created_at: "2026-04-02T13:00:00.000Z", content: "Next" });
            mockLoadLastProcessedMarker.mockResolvedValue(previousMarker());
            mockFetchNewToots.mockResolvedValue([next, failing]);
            mockPost.mockImplementation(async (content: string) => {
                if (content === "Broken") throw new Error("permanent error");
                return {
                    root: { uri: "at://next", cid: "cid-next" },
                    parent: { uri: "at://next", cid: "cid-next" }
                };
            });
            vi.spyOn(console, "error").mockImplementation(() => {});

            await importMain();

            // first attempt fails: nothing else is posted, marker stays
            expect(mockPost).toHaveBeenCalledTimes(1);
            expect(mockSaveLastProcessedMarker).not.toHaveBeenCalled();

            await (intervalCallback as () => Promise<void>)();

            // second attempt fails as well: status is skipped and processing continues
            expect(mockPost).toHaveBeenCalledTimes(3);
            expect(mockPost).toHaveBeenNthCalledWith(3, "Next", [], undefined, expect.any(Object));
            expect(mockSaveLastProcessedMarker).toHaveBeenCalledWith(
                makeProcessedMarker(new Date(next.created_at).getTime(), "2")
            );
        });

        it("should persist partial progress and resume a partially published status", async () => {
            const status = makeStatus({ id: "1", created_at: "2026-04-02T12:00:00.000Z", content: "Long" });
            mockLoadLastProcessedMarker.mockResolvedValue(previousMarker());
            mockFetchNewToots.mockResolvedValue([status]);

            const firstPart = { uri: "at://part1", cid: "cid-part1" };
            const secondPart = { uri: "at://part2", cid: "cid-part2" };
            const savedStates: unknown[] = [];
            mockSaveThreadState.mockImplementation(async (state: unknown) => {
                savedStates.push(structuredClone(state));
            });

            mockPost
                .mockImplementationOnce(async (_content, _attachments, _thread, options) => {
                    await options.onProgress({ root: firstPart, parent: firstPart, completedParts: 1 });
                    throw new Error("second part failed");
                })
                .mockImplementationOnce(async (_content, _attachments, _thread, options) => {
                    expect(options.resumeFrom).toEqual({ root: firstPart, parent: firstPart, completedParts: 1 });
                    return { root: firstPart, parent: secondPart };
                });
            vi.spyOn(console, "error").mockImplementation(() => {});

            await importMain();

            expect(savedStates).toEqual([{ "1": { root: firstPart, parent: firstPart, completedParts: 1 } }]);
            expect(mockSaveLastProcessedMarker).not.toHaveBeenCalled();

            // the next cycle continues with the partial entry, which must not count as finished
            await (intervalCallback as () => Promise<void>)();

            expect(mockPost).toHaveBeenCalledTimes(2);
            expect(savedStates.at(-1)).toEqual({ "1": { root: firstPart, parent: secondPart } });
            expect(mockSaveLastProcessedMarker).toHaveBeenCalledWith(
                makeProcessedMarker(new Date(status.created_at).getTime(), "1")
            );
        });
    });

    // ── Fetching & skipped replies ───────────────────────────────────

    describe("fetching", () => {
        it("should pass the last processed marker to fetchNewToots", async () => {
            const marker = makeProcessedMarker(new Date("2026-04-01T00:00:00.000Z").getTime(), "7");
            mockLoadLastProcessedMarker.mockResolvedValue(marker);

            await importMain();

            expect(mockFetchNewToots).toHaveBeenCalledWith(marker);
        });

        it("should log new replies that do not directly follow their parent", async () => {
            const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
            const oldRoot = makeStatus({ id: "1", created_at: "2026-03-30T12:00:00.000Z", content: "Old root" });
            const oldReply = makeStatus({
                id: "2",
                created_at: "2026-03-31T10:00:00.000Z",
                in_reply_to_id: "99"
            });
            const other = makeStatus({ id: "3", created_at: "2026-04-02T12:00:00.000Z", content: "Other" });
            const lateReply = makeStatus({
                id: "4",
                created_at: "2026-04-02T13:00:00.000Z",
                content: "Late reply",
                in_reply_to_id: "1"
            });
            mockLoadLastProcessedMarker.mockResolvedValue(
                makeProcessedMarker(new Date("2026-04-01T00:00:00.000Z").getTime())
            );
            mockFetchNewToots.mockResolvedValue([lateReply, other, oldReply, oldRoot]);

            await importMain();

            expect(mockPost).toHaveBeenCalledTimes(1);
            expect(mockPost).toHaveBeenCalledWith("Other", [], undefined, expect.any(Object));

            const skipLogs = logSpy.mock.calls
                .map(([line]) => JSON.parse(String(line)))
                .filter((entry) => entry.message === "Skipping reply that does not directly follow its parent status");
            // only the new reply is logged, the already processed one is not
            expect(skipLogs).toHaveLength(1);
            expect(skipLogs[0].context).toEqual({ statusId: "4", parentStatusId: "1" });
        });
    });

    // ── Persistence failures ─────────────────────────────────────────

    describe("persistence failures", () => {
        const previousMarker = () => makeProcessedMarker(new Date("2026-04-01T00:00:00.000Z").getTime());

        beforeEach(() => {
            vi.spyOn(console, "warn").mockImplementation(() => {});
            vi.spyOn(console, "error").mockImplementation(() => {});
        });

        it("should not repost a status when saving the thread state fails", async () => {
            const status = makeStatus({ id: "1", created_at: "2026-04-02T12:00:00.000Z", content: "Long" });
            const part = { uri: "at://part1", cid: "cid-part1" };
            mockLoadLastProcessedMarker.mockResolvedValue(previousMarker());
            mockFetchNewToots.mockResolvedValue([status]);
            mockSaveThreadState.mockRejectedValue(new Error("disk full"));
            mockPost.mockImplementation(async (_content, _attachments, _thread, options) => {
                await options.onProgress({ root: part, parent: part, completedParts: 1, parts: ["Long"] });
                return { root: part, parent: part };
            });

            await importMain();

            expect(mockPost).toHaveBeenCalledTimes(1);
            expect(mockSaveLastProcessedMarker).toHaveBeenCalledWith(
                makeProcessedMarker(new Date(status.created_at).getTime(), "1")
            );

            // next cycle: the status is known in memory, and saving the state is retried
            mockSaveThreadState.mockReset().mockResolvedValue(undefined);
            await (intervalCallback as () => Promise<void>)();

            expect(mockPost).toHaveBeenCalledTimes(1);
            expect(mockSaveThreadState).toHaveBeenCalledWith({ "1": { root: part, parent: part } });
        });

        it("should not repost statuses when saving the marker fails and retry saving it", async () => {
            const status = makeStatus({ id: "1", created_at: "2026-04-02T12:00:00.000Z", content: "Post" });
            const expectedMarker = makeProcessedMarker(new Date(status.created_at).getTime(), "1");
            mockLoadLastProcessedMarker.mockResolvedValue(previousMarker());
            mockFetchNewToots.mockResolvedValue([status]);
            mockSaveLastProcessedMarker.mockRejectedValueOnce(new Error("disk full"));
            // the thread state on disk is lost as well, so only the in-memory marker prevents a repost
            mockSaveThreadState.mockRejectedValue(new Error("disk full"));

            await importMain();
            expect(mockPost).toHaveBeenCalledTimes(1);

            await (intervalCallback as () => Promise<void>)();

            expect(mockPost).toHaveBeenCalledTimes(1);
            expect(mockFetchNewToots).toHaveBeenLastCalledWith(expectedMarker);
            expect(mockSaveLastProcessedMarker).toHaveBeenCalledTimes(2);
            expect(mockSaveLastProcessedMarker).toHaveBeenLastCalledWith(expectedMarker);
        });

        it("should keep the app running when saving the marker on the first run fails", async () => {
            mockLoadLastProcessedMarker.mockResolvedValue(makeProcessedMarker(0));
            mockFetchNewToots.mockResolvedValue([makeStatus({ created_at: "2026-04-02T12:00:00.000Z" })]);
            mockSaveLastProcessedMarker.mockRejectedValueOnce(new Error("disk full"));

            await importMain();
            await (intervalCallback as () => Promise<void>)();

            // the marker from the first run is used and its save is retried, nothing is posted
            expect(mockPost).not.toHaveBeenCalled();
            expect(mockSaveLastProcessedMarker).toHaveBeenCalledTimes(2);
        });
    });

    // ── Partial messages ─────────────────────────────────────────────

    describe("partial messages", () => {
        const previousMarker = () => makeProcessedMarker(new Date("2026-04-01T00:00:00.000Z").getTime());
        const firstPart = { uri: "at://part1", cid: "cid-part1" };

        it("should pass the stored parts when resuming a partially published status", async () => {
            const status = makeStatus({ id: "1", created_at: "2026-04-02T12:00:00.000Z", content: "Edited" });
            mockLoadLastProcessedMarker.mockResolvedValue(previousMarker());
            mockFetchNewToots.mockResolvedValue([status]);
            mockLoadThreadState.mockResolvedValue({
                "1": { root: firstPart, parent: firstPart, completedParts: 1, parts: ["Original 1", "Original 2"] }
            });

            await importMain();

            expect(mockPost).toHaveBeenCalledWith("Edited", [], undefined, {
                resumeFrom: {
                    root: firstPart,
                    parent: firstPart,
                    completedParts: 1,
                    parts: ["Original 1", "Original 2"]
                },
                onProgress: expect.any(Function)
            });
        });

        it("should finish a partially published status as it is when it is skipped", async () => {
            vi.stubEnv("MAX_POST_ATTEMPTS", "1");
            vi.spyOn(console, "error").mockImplementation(() => {});
            const status = makeStatus({ id: "1", created_at: "2026-04-02T12:00:00.000Z", content: "Long" });
            mockLoadLastProcessedMarker.mockResolvedValue(previousMarker());
            mockFetchNewToots.mockResolvedValue([status]);
            const savedStates: unknown[] = [];
            mockSaveThreadState.mockImplementation(async (state: unknown) => {
                savedStates.push(structuredClone(state));
            });
            mockPost.mockImplementation(async (_content, _attachments, _thread, options) => {
                await options.onProgress({ root: firstPart, parent: firstPart, completedParts: 1, parts: ["a", "b"] });
                throw new Error("permanent error");
            });

            await importMain();

            expect(savedStates.at(-1)).toEqual({ "1": { root: firstPart, parent: firstPart } });
            expect(mockSaveLastProcessedMarker).toHaveBeenCalledWith(
                makeProcessedMarker(new Date(status.created_at).getTime(), "1")
            );
        });
    });

    // ── Interval ─────────────────────────────────────────────────────

    describe("interval", () => {
        it("should fetch toots again when interval fires", async () => {
            mockLoadLastProcessedMarker.mockResolvedValue(makeProcessedMarker(0));
            mockFetchNewToots.mockResolvedValue([]);

            await importMain();

            expect(mockFetchNewToots).toHaveBeenCalledTimes(1);

            expect(intervalCallback).not.toBeNull();
            await (intervalCallback as () => Promise<void>)();
            await flushPromises();

            expect(mockFetchNewToots).toHaveBeenCalledTimes(2);
        });

        it("should not set up interval when login fails", async () => {
            const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
            mockLogin.mockRejectedValue(new Error("login failed"));

            await importMain();

            expect(intervalCallback).toBeNull();
            consoleSpy.mockRestore();
        });

        it("should skip overlapping interval runs", async () => {
            const resolveFetchRef: { current: (() => void) | null } = { current: null };
            mockLoadLastProcessedMarker.mockResolvedValue(makeProcessedMarker(0));
            mockFetchNewToots.mockResolvedValueOnce([]).mockImplementation(
                () =>
                    new Promise<void>((resolve) => {
                        resolveFetchRef.current = () => resolve();
                    })
            );

            await importMain();
            expect(intervalCallback).not.toBeNull();

            const firstTickPromise = (intervalCallback as () => Promise<void>)();
            const secondTickPromise = (intervalCallback as () => Promise<void>)();
            await flushPromises();

            expect(mockFetchNewToots).toHaveBeenCalledTimes(2);

            if (resolveFetchRef.current) {
                resolveFetchRef.current();
            }
            await firstTickPromise;
            await secondTickPromise;
        });
    });
});
