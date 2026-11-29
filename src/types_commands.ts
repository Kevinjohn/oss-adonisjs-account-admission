import type { BaseCommand } from '@adonisjs/core/ace'
import type { CommandMetaData } from '@adonisjs/core/types/ace'

/** Command names registered by the package's `./commands` loader. */
export type AdmissionCommandName =
  'admission:approve' | 'admission:bootstrap' | 'admission:grant-invitation' | 'admission:revoke'

/** Lists the commands registered by the package's `./commands` loader. */
export declare function getMetaData(): Promise<CommandMetaData[]>

/** Loads a listed command from its metadata. */
export declare function getCommand(metaData: CommandMetaData): Promise<typeof BaseCommand | null>
