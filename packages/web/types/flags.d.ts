import { type Props } from './bucket.ts';
type Client = {
    _fb?: () => unknown[];
} | unknown[] | undefined;
/** An experiment's variant key: 'A' or 'B' for an A/B test, the control first. */
export type Variant = string;
export type { Props as FlagProperties };
/** What `@datacub/server`'s getBootstrap() returns, for init({ bootstrap }). */
export type Bootstrap = {
    distinctId: string;
    flags: Record<string, true | string>;
    payloads: Record<string, unknown>;
    experiments: Record<string, string>;
};
export declare function makeFlags(client: () => Client): {
    flag: (key: string) => Promise<boolean>;
    flagValue: (key: string) => Promise<boolean | string>;
    flagPayload: (key: string) => Promise<unknown>;
    setFlagProperties: (p: Props) => void;
    experiment: (key: string) => Promise<Variant>;
};
