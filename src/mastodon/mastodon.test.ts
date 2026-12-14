import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchNewToots, resetCache } from "./mastodon.js";
import type { Account, Status } from "./types.js";

function makeAccount(overrides: Partial<Account> = {}): Account {
    return {
        id: "12345",
        username: "testuser",
        acct: "testuser",
        display_name: "Test User",
        url: "https://mastodon.example/@testuser",
        avatar: "https://mastodon.example/avatar.png",
        header: "https://mastodon.example/header.png",
        note: "A test account",
        followers_count: 10,
        following_count: 5,
        statuses_count: 100,
        last_status_at: "2026-04-01",
        emojis: [],
        ...overrides
    };
}

function makeStatus(overrides: Partial<Status> = {}): Status {
    return {
        id: "1",
        created_at: "2026-04-01T12:00:00.000Z",
        in_reply_to_id: null,
        in_reply_to_account_id: null,
        sensitive: false,
        spoiler_text: "",
        visibility: "public",
        language: "en",
        uri: "https://mastodon.example/statuses/1",
        url: "https://mastodon.example/@testuser/1",
        replies_count: 0,
        reblogs_count: 0,
        favourites_count: 0,
        content: "<p>Hello world</p>",
        reblog: null,
        account: makeAccount(),
        media_attachments: [],
        mentions: [],
        tags: [],
        emojis: [],
        ...overrides
    };
}

function mockFetch(
    responses: Map<
        string,
        {
            ok: boolean;
            json: () => Promise<unknown>;
            status?: number;
            statusText?: string;
            headers?: Headers;
        }
    >
) {
    return vi.fn((input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const match = responses.get(url);
        if (match) {
            return Promise.resolve({
                ok: match.ok,
                status: match.status ?? (match.ok ? 200 : 500),
                statusText: match.statusText ?? (match.ok ? "OK" : "Internal Server Error"),
                json: match.json,
                headers: match.headers ?? new Headers()
            } as Response);
        }
        return Promise.reject(new Error(`Unexpected fetch call: ${url}`));
    });
}

describe("mastodon", () => {
    const INSTANCE_URL = "https://mastodon.example";
    const USERNAME = "testuser";
    const ACCOUNT_ID = "12345";

    beforeEach(() => {
        resetCache();
        vi.stubEnv("MASTODON_INSTANCE", INSTANCE_URL);
        vi.stubEnv("MASTODON_USER", USERNAME);
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    describe("loadSettings / environment variables", () => {
        it("should throw when MASTODON_INSTANCE is not set", async () => {
            vi.stubEnv("MASTODON_INSTANCE", "");
            // loadSettings checks for truthiness, empty string is falsy
            await expect(fetchNewToots()).rejects.toThrow("MASTODON_INSTANCE environment variable is not set.");
        });

        it("should throw when MASTODON_USER is not set", async () => {
            vi.stubEnv("MASTODON_USER", "");
            await expect(fetchNewToots()).rejects.toThrow("MASTODON_USER environment variable is not set.");
        });
    });

    describe("API error handling", () => {
        it("should throw when account lookup fails", async () => {
            const responses = new Map([
                [
                    `${INSTANCE_URL}/api/v1/accounts/lookup?acct=${USERNAME}`,
                    { ok: false, json: async () => ({}), status: 404, statusText: "Not Found" }
                ]
            ]);
            vi.stubGlobal("fetch", mockFetch(responses));

            await expect(fetchNewToots()).rejects.toThrow(`Failed to fetch account for ${USERNAME}: 404 Not Found`);
        });

        it("should throw when statuses fetch fails", async () => {
            const responses = new Map([
                [
                    `${INSTANCE_URL}/api/v1/accounts/lookup?acct=${USERNAME}`,
                    { ok: true, json: async () => makeAccount() }
                ],
                [
                    `${INSTANCE_URL}/api/v1/accounts/${ACCOUNT_ID}/statuses`,
                    { ok: false, json: async () => ({}), status: 500, statusText: "Internal Server Error" }
                ]
            ]);
            vi.stubGlobal("fetch", mockFetch(responses));

            await expect(fetchNewToots()).rejects.toThrow(
                `Failed to fetch statuses for account ${ACCOUNT_ID}: 500 Internal Server Error`
            );
        });
    });

    describe("fetchNewToots", () => {
        it("should return all original statuses", async () => {
            const statuses: Status[] = [
                makeStatus({ id: "1", content: "<p>Post 1</p>" }),
                makeStatus({ id: "2", content: "<p>Post 2</p>" })
            ];

            const responses = new Map([
                [
                    `${INSTANCE_URL}/api/v1/accounts/lookup?acct=${USERNAME}`,
                    { ok: true, json: async () => makeAccount() }
                ],
                [`${INSTANCE_URL}/api/v1/accounts/${ACCOUNT_ID}/statuses`, { ok: true, json: async () => statuses }]
            ]);
            vi.stubGlobal("fetch", mockFetch(responses));

            const result = await fetchNewToots();
            expect(result).toHaveLength(2);
            expect(result[0].id).toBe("1");
            expect(result[1].id).toBe("2");
        });

        it("should load additional pages via next link", async () => {
            const pageOne: Status[] = [makeStatus({ id: "1", content: "<p>Post 1</p>" })];
            const pageTwo: Status[] = [makeStatus({ id: "2", content: "<p>Post 2</p>" })];
            const nextLink = `${INSTANCE_URL}/api/v1/accounts/${ACCOUNT_ID}/statuses?max_id=1`;

            const responses = new Map([
                [
                    `${INSTANCE_URL}/api/v1/accounts/lookup?acct=${USERNAME}`,
                    { ok: true, json: async () => makeAccount() }
                ],
                [
                    `${INSTANCE_URL}/api/v1/accounts/${ACCOUNT_ID}/statuses`,
                    {
                        ok: true,
                        json: async () => pageOne,
                        headers: new Headers({ Link: `<${nextLink}>; rel="next"` })
                    }
                ],
                [nextLink, { ok: true, json: async () => pageTwo }]
            ]);
            const fetchMock = mockFetch(responses);
            vi.stubGlobal("fetch", fetchMock);

            const result = await fetchNewToots({ createdAt: new Date("2026-01-01T00:00:00.000Z").getTime(), id: null });

            expect(result).toHaveLength(2);
            expect(result.map((status) => status.id)).toEqual(["1", "2"]);
            expect(fetchMock).toHaveBeenCalledWith(nextLink);
        });

        describe("pagination stop", () => {
            const STATUSES_URL = `${INSTANCE_URL}/api/v1/accounts/${ACCOUNT_ID}/statuses`;
            const PAGE_2_URL = `${STATUSES_URL}?max_id=page2`;
            const PAGE_3_URL = `${STATUSES_URL}?max_id=page3`;
            const processedMarker = { createdAt: new Date("2026-04-01T12:00:00.000Z").getTime(), id: "10" };

            function setupPages(pages: Status[][]) {
                const urls = [STATUSES_URL, PAGE_2_URL, PAGE_3_URL];
                const responses = new Map<string, { ok: boolean; json: () => Promise<unknown>; headers?: Headers }>([
                    [
                        `${INSTANCE_URL}/api/v1/accounts/lookup?acct=${USERNAME}`,
                        { ok: true, json: async () => makeAccount() }
                    ]
                ]);
                pages.forEach((page, index) => {
                    const next = urls[index + 1];
                    responses.set(urls[index], {
                        ok: true,
                        json: async () => page,
                        headers: next ? new Headers({ Link: `<${next}>; rel="next"` }) : new Headers()
                    });
                });
                const fetchMock = mockFetch(responses);
                vi.stubGlobal("fetch", fetchMock);
                return fetchMock;
            }

            const newStatus = (id: string, overrides: Partial<Status> = {}) =>
                makeStatus({ id, created_at: "2026-04-02T12:00:00.000Z", ...overrides });
            const oldStatus = (id: string, overrides: Partial<Status> = {}) =>
                makeStatus({ id, created_at: "2026-04-01T12:00:00.000Z", ...overrides });

            it("should stop paging at the page that contains an already processed status", async () => {
                const fetchMock = setupPages([[newStatus("12"), newStatus("11")], [oldStatus("10")], [oldStatus("9")]]);

                const result = await fetchNewToots(processedMarker);

                expect(result.map((status) => status.id)).toEqual(["12", "11", "10"]);
                expect(fetchMock).toHaveBeenCalledWith(PAGE_2_URL);
                expect(fetchMock).not.toHaveBeenCalledWith(PAGE_3_URL);
            });

            it("should load only the first page when it already contains a processed status", async () => {
                const fetchMock = setupPages([[newStatus("11"), oldStatus("10")], [oldStatus("9")]]);

                const result = await fetchNewToots(processedMarker);

                expect(result.map((status) => status.id)).toEqual(["11", "10"]);
                expect(fetchMock).not.toHaveBeenCalledWith(PAGE_2_URL);
            });

            it("should keep paging past processed statuses that are filtered out", async () => {
                vi.stubEnv("IGNORE_TAGS", "ignored");
                const fetchMock = setupPages([
                    [newStatus("12")],
                    [
                        oldStatus("10", { reblog: makeStatus({ id: "original" }) }),
                        oldStatus("9", { in_reply_to_id: "99", in_reply_to_account_id: "88" }),
                        oldStatus("8", { tags: [{ name: "ignored", url: "https://example.com/ignored" }] })
                    ],
                    [oldStatus("7")]
                ]);

                const result = await fetchNewToots(processedMarker);

                // "7" is the direct predecessor of "12" after filtering and must be part of the result
                expect(result.map((status) => status.id)).toEqual(["12", "7"]);
                expect(fetchMock).toHaveBeenCalledWith(PAGE_3_URL);
            });

            it("should load only the first page without a processed marker", async () => {
                const fetchMock = setupPages([[newStatus("12")], [oldStatus("10")]]);

                await fetchNewToots();

                expect(fetchMock).not.toHaveBeenCalledWith(PAGE_2_URL);
            });

            it("should load only the first page for the initial processed marker", async () => {
                const fetchMock = setupPages([[newStatus("12")], [oldStatus("10")]]);

                await fetchNewToots({ createdAt: 0, id: null });

                expect(fetchMock).not.toHaveBeenCalledWith(PAGE_2_URL);
            });
        });

        it("should keep replies to own account", async () => {
            const statuses: Status[] = [
                makeStatus({ id: "1", content: "<p>Normal post</p>" }),
                makeStatus({
                    id: "2",
                    content: "<p>Self reply</p>",
                    in_reply_to_id: "1",
                    in_reply_to_account_id: ACCOUNT_ID
                })
            ];

            const responses = new Map([
                [
                    `${INSTANCE_URL}/api/v1/accounts/lookup?acct=${USERNAME}`,
                    { ok: true, json: async () => makeAccount() }
                ],
                [`${INSTANCE_URL}/api/v1/accounts/${ACCOUNT_ID}/statuses`, { ok: true, json: async () => statuses }]
            ]);
            vi.stubGlobal("fetch", mockFetch(responses));

            const result = await fetchNewToots();
            expect(result).toHaveLength(2);
            expect(result[0].id).toBe("1");
            expect(result[1].id).toBe("2");
        });

        it("should filter out replies to other accounts", async () => {
            const statuses: Status[] = [
                makeStatus({ id: "1", content: "<p>Normal post</p>" }),
                makeStatus({ id: "2", content: "<p>Reply</p>", in_reply_to_id: "99", in_reply_to_account_id: "88" })
            ];

            const responses = new Map([
                [
                    `${INSTANCE_URL}/api/v1/accounts/lookup?acct=${USERNAME}`,
                    { ok: true, json: async () => makeAccount() }
                ],
                [`${INSTANCE_URL}/api/v1/accounts/${ACCOUNT_ID}/statuses`, { ok: true, json: async () => statuses }]
            ]);
            vi.stubGlobal("fetch", mockFetch(responses));

            const result = await fetchNewToots();
            expect(result).toHaveLength(1);
            expect(result[0].id).toBe("1");
        });

        it("should filter out reblogs", async () => {
            const statuses: Status[] = [
                makeStatus({ id: "1", content: "<p>Normal post</p>" }),
                makeStatus({ id: "2", content: "<p>Reblog</p>", reblog: makeStatus({ id: "original" }) })
            ];

            const responses = new Map([
                [
                    `${INSTANCE_URL}/api/v1/accounts/lookup?acct=${USERNAME}`,
                    { ok: true, json: async () => makeAccount() }
                ],
                [`${INSTANCE_URL}/api/v1/accounts/${ACCOUNT_ID}/statuses`, { ok: true, json: async () => statuses }]
            ]);
            vi.stubGlobal("fetch", mockFetch(responses));

            const result = await fetchNewToots();
            expect(result).toHaveLength(1);
            expect(result[0].id).toBe("1");
        });

        it("should filter out posts that are only reply to another account (in_reply_to_account_id set)", async () => {
            const statuses: Status[] = [
                makeStatus({ id: "1", content: "<p>Normal post</p>" }),
                makeStatus({ id: "2", content: "<p>Partial reply</p>", in_reply_to_account_id: "88" })
            ];

            const responses = new Map([
                [
                    `${INSTANCE_URL}/api/v1/accounts/lookup?acct=${USERNAME}`,
                    { ok: true, json: async () => makeAccount() }
                ],
                [`${INSTANCE_URL}/api/v1/accounts/${ACCOUNT_ID}/statuses`, { ok: true, json: async () => statuses }]
            ]);
            vi.stubGlobal("fetch", mockFetch(responses));

            const result = await fetchNewToots();
            expect(result).toHaveLength(1);
            expect(result[0].id).toBe("1");
        });

        it("should filter out tags", async () => {
            vi.stubEnv("IGNORE_TAGS", "example,unused");
            const statuses: Status[] = [
                makeStatus({ id: "1", content: "<p>Post without tags</p>" }),
                makeStatus({
                    id: "2",
                    content: "<p>Post with tags</p>",
                    tags: [{ name: "example", url: "https://example.com/example" }]
                }),
                makeStatus({
                    id: "3",
                    content: "<p>Post with tags</p>",
                    tags: [{ name: "EXAMPLE", url: "https://example.com/EXAMPLE" }]
                })
            ];

            const responses = new Map([
                [
                    `${INSTANCE_URL}/api/v1/accounts/lookup?acct=${USERNAME}`,
                    { ok: true, json: async () => makeAccount() }
                ],
                [`${INSTANCE_URL}/api/v1/accounts/${ACCOUNT_ID}/statuses`, { ok: true, json: async () => statuses }]
            ]);
            vi.stubGlobal("fetch", mockFetch(responses));

            const result = await fetchNewToots();
            expect(result).toHaveLength(1);
            expect(result[0].id).toBe("1");
        });

        it("should return empty array when all statuses are filtered", async () => {
            const statuses: Status[] = [
                makeStatus({ id: "1", in_reply_to_id: "99", in_reply_to_account_id: "88" }),
                makeStatus({ id: "2", reblog: makeStatus({ id: "original" }) })
            ];

            const responses = new Map([
                [
                    `${INSTANCE_URL}/api/v1/accounts/lookup?acct=${USERNAME}`,
                    { ok: true, json: async () => makeAccount() }
                ],
                [`${INSTANCE_URL}/api/v1/accounts/${ACCOUNT_ID}/statuses`, { ok: true, json: async () => statuses }]
            ]);
            vi.stubGlobal("fetch", mockFetch(responses));

            const result = await fetchNewToots();
            expect(result).toHaveLength(0);
        });
    });

    describe("caching / resetCache", () => {
        it("should cache account and not re-fetch on second call", async () => {
            const statuses: Status[] = [makeStatus({ id: "1" })];

            const responses = new Map([
                [
                    `${INSTANCE_URL}/api/v1/accounts/lookup?acct=${USERNAME}`,
                    { ok: true, json: async () => makeAccount() }
                ],
                [`${INSTANCE_URL}/api/v1/accounts/${ACCOUNT_ID}/statuses`, { ok: true, json: async () => statuses }]
            ]);
            const fetchMock = mockFetch(responses);
            vi.stubGlobal("fetch", fetchMock);

            await fetchNewToots();
            await fetchNewToots();

            // account lookup should be called once, statuses twice
            const accountCalls = fetchMock.mock.calls.filter(
                ([url]: [string | URL | Request]) => typeof url === "string" && url.includes("/accounts/lookup")
            );
            const statusCalls = fetchMock.mock.calls.filter(
                ([url]: [string | URL | Request]) => typeof url === "string" && url.includes("/statuses")
            );
            expect(accountCalls).toHaveLength(1);
            expect(statusCalls).toHaveLength(2);
        });

        it("should re-fetch account after resetCache", async () => {
            const statuses: Status[] = [makeStatus({ id: "1" })];

            const responses = new Map([
                [
                    `${INSTANCE_URL}/api/v1/accounts/lookup?acct=${USERNAME}`,
                    { ok: true, json: async () => makeAccount() }
                ],
                [`${INSTANCE_URL}/api/v1/accounts/${ACCOUNT_ID}/statuses`, { ok: true, json: async () => statuses }]
            ]);
            const fetchMock = mockFetch(responses);
            vi.stubGlobal("fetch", fetchMock);

            await fetchNewToots();
            resetCache();
            await fetchNewToots();

            const accountCalls = fetchMock.mock.calls.filter(
                ([url]: [string | URL | Request]) => typeof url === "string" && url.includes("/accounts/lookup")
            );
            expect(accountCalls).toHaveLength(2);
        });
    });
});
