export type BlueSkySettings = {
    url: string;
    handle: string;
    password: string;
    maxPostLength: number;
};

export type BlueskyPostReference = {
    uri: string;
    cid: string;
};

export type BlueskyThreadReference = {
    root: BlueskyPostReference;
    parent: BlueskyPostReference;
};

/** Reference of the last published part plus the number of parts already published. */
export type BlueskyPostProgress = BlueskyThreadReference & {
    completedParts: number;
    /** All parts of the message as split on the first attempt. Missing in state from older versions. */
    parts?: string[];
};
