export const sessionFolder = (task: string, arm: string, round = 1): string => `${task}-${arm}${round > 1 ? `-${round}` : ''}`;
