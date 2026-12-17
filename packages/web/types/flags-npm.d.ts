export type { Bootstrap, FlagProperties, Variant } from './flags.ts';
export declare const flag: (key: string) => Promise<boolean>, flagValue: (key: string) => Promise<boolean | string>, flagPayload: (key: string) => Promise<unknown>, setFlagProperties: (p: import("./bucket.ts").Props) => void, experiment: (key: string) => Promise<import("./flags.ts").Variant>;
