export function shouldSyncServiceStages(options: {
  autoSyncOnSave: boolean;
  stagesEditedInSession: boolean;
  scheduledOpenCount: number;
  driftedOpenCount: number;
}): boolean {
  return options.autoSyncOnSave && (
    options.driftedOpenCount > 0 ||
    (options.stagesEditedInSession && options.scheduledOpenCount > 0)
  );
}
