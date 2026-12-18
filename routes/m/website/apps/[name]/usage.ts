import type { Locale, PageErrorReport as ErrorReport } from 'eigen-sdk/official'
import type { AppUsage } from '../../../../../apps/usage-tools'
import { ownerRun } from '../../../../../live'
import { appErrorReport } from '../../../../../apps/app-errors'

/** The Usage card's data (website.app_usage): the figures, or why they could not be read. */
export async function loadUsage(
  user: Parameters<typeof ownerRun>[0],
  name: string,
  locale: Locale,
): Promise<{ usage: AppUsage | null; usageError: ErrorReport | null }> {
  try {
    return {
      usage: await ownerRun<AppUsage>(user, 'website.app_usage', { name }),
      usageError: null,
    }
  } catch (err) {
    return {
      usage: null,
      usageError: appErrorReport(err, {
        locale,
        attempted: `Reading the usage of ${name}`,
        tool: 'website.app_usage',
        input: { name },
      }),
    }
  }
}
