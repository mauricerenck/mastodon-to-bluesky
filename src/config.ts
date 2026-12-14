import { logger } from "./logger.js";

type IntConfig = {
    defaultValue: number;
    min: number;
    max: number;
    /** Clamp out-of-range values to the allowed range (with a warning) instead of throwing. */
    clampToRange?: boolean;
};

export function getIntegerEnv(name: string, config: IntConfig): number {
    const raw = process.env[name];
    if (raw === undefined || raw.trim() === "") {
        return config.defaultValue;
    }

    const trimmed = raw.trim();
    // Number.parseInt would accept trailing garbage such as "5abc", so require plain digits.
    if (!/^[+-]?\d+$/.test(trimmed)) {
        throw new Error(`${name} must be an integer.`);
    }

    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed)) {
        throw new Error(`${name} must be an integer.`);
    }

    if (parsed < config.min || parsed > config.max) {
        if (config.clampToRange) {
            const clamped = Math.min(Math.max(parsed, config.min), config.max);
            logger.warn(`${name} is out of range, using ${clamped} instead`, {
                configured: parsed,
                min: config.min,
                max: config.max
            });
            return clamped;
        }

        throw new Error(`${name} must be between ${config.min} and ${config.max}.`);
    }

    return parsed;
}
