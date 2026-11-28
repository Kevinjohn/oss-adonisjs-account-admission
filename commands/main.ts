// Source tests use this loader. The build generates its own with adonis-kit.
import { ListLoader } from '@adonisjs/core/ace'
import ApproveAdmission from './approve.ts'
import BootstrapAdmission from './bootstrap.ts'
import GrantInvitationEvidence from './grant_invitation.ts'
import RevokeAdmission from './revoke.ts'

const loader = new ListLoader([
  ApproveAdmission,
  BootstrapAdmission,
  GrantInvitationEvidence,
  RevokeAdmission,
])
export const getMetaData = loader.getMetaData.bind(loader)
export const getCommand = loader.getCommand.bind(loader)
