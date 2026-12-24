export const FAILED_MEANING = 'meaning check:';
export const droppedByMeaning = (d: { excluded: { capabilityId: string; reason: string }[] }): string[] => d.excluded.filter((x) => x.reason.startsWith(FAILED_MEANING)).map((x) => x.capabilityId);
