import { afterEach, describe, expect, it, vi } from "vitest";
import { getIntegerEnv } from "./config.js";

const config = { defaultValue: 5, min: 1, max: 10 };

describe("getIntegerEnv", () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    it("should return the default value when the variable is not set", () => {
        delete process.env.TEST_INT;
        expect(getIntegerEnv("TEST_INT", config)).toBe(5);
    });

    it("should return the default value when the variable is blank", () => {
        vi.stubEnv("TEST_INT", "   ");
        expect(getIntegerEnv("TEST_INT", config)).toBe(5);
    });

    it("should parse a valid integer and ignore surrounding whitespace", () => {
        vi.stubEnv("TEST_INT", " 7 ");
        expect(getIntegerEnv("TEST_INT", config)).toBe(7);
    });

    it.each(["5abc", "abc", "5.5", "1e3", "0x5", "5 6"])("should reject the non-integer value %j", (value) => {
        vi.stubEnv("TEST_INT", value);
        expect(() => getIntegerEnv("TEST_INT", config)).toThrow("TEST_INT must be an integer.");
    });

    it.each(["0", "11", "-3"])("should reject the out-of-range value %j", (value) => {
        vi.stubEnv("TEST_INT", value);
        expect(() => getIntegerEnv("TEST_INT", config)).toThrow("TEST_INT must be between 1 and 10.");
    });

    it("should clamp too large values and warn when clampToRange is set", () => {
        const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.stubEnv("TEST_INT", "500");

        expect(getIntegerEnv("TEST_INT", { ...config, clampToRange: true })).toBe(10);
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("TEST_INT is out of range, using 10 instead"));
    });

    it("should clamp too small values when clampToRange is set", () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        vi.stubEnv("TEST_INT", "0");

        expect(getIntegerEnv("TEST_INT", { ...config, clampToRange: true })).toBe(1);
    });

    it("should still reject non-integer values when clampToRange is set", () => {
        vi.stubEnv("TEST_INT", "5abc");
        expect(() => getIntegerEnv("TEST_INT", { ...config, clampToRange: true })).toThrow(
            "TEST_INT must be an integer."
        );
    });
});
