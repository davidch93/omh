/** On every notice, question and permission request OMH puts in a session, to tell them from others'. */
export const METADATA = { source: "omh" } as const;

/** On a check that only reads what the user's rules say, which must never open a request (#134). */
export const RULES_ONLY = { ...METADATA, rulesOnly: true } as const;
