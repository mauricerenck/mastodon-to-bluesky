import { afterEach, describe, expect, it, vi } from "vitest";
import { logger } from "./logger.js";

describe("logger", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("serializes Error details in JSON logs", () => {
        const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
        const error = new Error("Request failed");
        Object.assign(error, { code: "E_REQUEST" });

        logger.error("Operation failed", { error, statusId: "status-1" });

        expect(consoleSpy).toHaveBeenCalledTimes(1);
        const payload = JSON.parse(consoleSpy.mock.calls[0][0] as string);
        expect(payload).toMatchObject({
            level: "error",
            message: "Operation failed",
            context: {
                error: {
                    name: "Error",
                    message: "Request failed",
                    code: "E_REQUEST",
                    stack: expect.any(String)
                },
                statusId: "status-1"
            }
        });
    });

    it("serializes error causes and non-Error throw values", () => {
        const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
        const cause = new Error("Connection refused");
        const error = new Error("Request failed");
        Object.defineProperty(error, "cause", { value: cause });

        logger.error("Request failed", { error, secondaryError: "timeout" });
        logger.error("Unknown failure", { error: "plain failure" });

        const firstPayload = JSON.parse(consoleSpy.mock.calls[0][0] as string);
        const secondPayload = JSON.parse(consoleSpy.mock.calls[1][0] as string);
        expect(firstPayload.context.error.cause).toMatchObject({
            name: "Error",
            message: "Connection refused",
            stack: expect.any(String)
        });
        expect(firstPayload.context.secondaryError).toBe("timeout");
        expect(secondPayload.context.error).toEqual({ message: "plain failure" });
    });

    it("serializes Error values stored under any context key", () => {
        const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

        logger.warn("Upload failed", { uploadError: new Error("Too large"), nested: { inner: new Error("Inner") } });

        const payload = JSON.parse(consoleSpy.mock.calls[0][0] as string);
        expect(payload.context.uploadError).toMatchObject({ name: "Error", message: "Too large" });
        expect(payload.context.nested.inner).toMatchObject({ name: "Error", message: "Inner" });
    });

    it("does not throw on circular references or BigInt values", () => {
        const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
        const circular: Record<string, unknown> = { name: "loop" };
        circular.self = circular;
        const shared = { value: 1 };

        expect(() => logger.info("Odd context", { circular, big: 10n, a: shared, b: shared })).not.toThrow();

        const payload = JSON.parse(consoleSpy.mock.calls[0][0] as string);
        expect(payload.context.circular).toEqual({ name: "loop", self: "[Circular]" });
        expect(payload.context.big).toBe("10");
        expect(payload.context.a).toEqual({ value: 1 });
        expect(payload.context.b).toEqual({ value: 1 });
    });
});
