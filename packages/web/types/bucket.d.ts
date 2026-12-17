export declare function bucket(seed: string, id: string): number;
/** Is a flag on for this visitor? rollout is a whole percentage. Raising it only adds visitors. */
export declare const flagOn: (key: string, rollout: number, id: string) => boolean;
/** An experiment's version for this visitor: 50/50, seeded by the experiment's id, so a new
 * experiment under an old key starts a fresh split. */
export declare const variantOf: (experimentId: string, id: string) => 'A' | 'B';
export type Rule = {
    type: 'person' | 'group';
    group?: string;
    property: string;
    op: 'eq' | 'neq' | 'in' | 'not_in' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'is_set' | 'is_not_set';
    values?: unknown[];
};
/** The caller's properties for rules: datacub never looks up stored ones. */
export type Props = {
    person?: Record<string, unknown>;
    groups?: Record<string, Record<string, unknown>>;
};
export type VariantDef = {
    key: string;
    weight: number;
    payload?: unknown;
};
export type FlagDef = {
    key: string;
    algo: number;
    rollout: number;
    variants: VariantDef[] | null;
    payload: unknown;
    rules: Rule[] | null;
};
export type ExperimentDef = {
    key: string;
    id: string;
    algo: number;
    variants: VariantDef[];
    rules: Rule[] | null;
};
/** false, true, or a variant key; payload null when there is none. */
export type FlagResult = {
    value: boolean | string;
    payload: unknown;
};
/** Do these properties pass every rule? A missing (or null) property matches only is_not_set.
 * eq, neq, in, not_in and contains compare String(x) with any of the values; gt, gte, lt and lte
 * compare Number(x) with Number(values[0]), and NaN never matches. */
export declare function matches(rules: Rule[], props: Props): boolean;
/** A flag's value and payload for this id. */
export declare function evalFlag(def: FlagDef, id: string, props: Props): FlagResult;
/** An experiment's variant key for this id. Never throws on a valid def, never null:
 * variants[0] is the control, the answer when the rules do not match. */
export declare function evalExperiment(def: ExperimentDef, id: string, props: Props): string;
