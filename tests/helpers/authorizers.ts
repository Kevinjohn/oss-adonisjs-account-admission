import type { AuthorizationCallbacks } from '@kevinjohn/adonisjs-account-kit/types'

export const allowAll: AuthorizationCallbacks = {
  invite: async () => true,
  manageInvitation: async () => true,
  listInvitations: async () => true,
}
