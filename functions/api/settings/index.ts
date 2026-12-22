import type { SettingsResponse } from '../../../shared/types';
import type { Env } from '../../lib/env';
import { canDeleteFiles } from '../../lib/google-drive';
import { json } from '../../lib/http';
import { readSettings, settingsAvailable } from '../../lib/settings';

/** GET /api/settings: synced gallery settings plus which optional features are configured. */
export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  const settings = await readSettings(env);
  const body: SettingsResponse = {
    excludedFolderIds: settings.excludedFolderIds,
    settingsAvailable: settingsAvailable(env),
    canDelete: canDeleteFiles(env),
  };
  return json(body);
};
