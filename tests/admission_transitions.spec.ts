import { test } from '@japa/runner'
import { E_ADMISSION_CONFLICT, E_ADMISSION_INVALID_TRANSITION } from '../src/errors.ts'
import { resolveNextApprovalStatus, type AdmissionTransition } from '../src/decisions.ts'

type Status = 'approved' | 'rejected' | 'revoked'

function thrownBy(run: () => unknown): unknown {
  try {
    run()
  } catch (error) {
    return error
  }
  return undefined
}

test.group('admission transitions', () => {
  test('follow the transition table and refuse every other cell', ({ assert }) => {
    const table: Record<string, Record<AdmissionTransition, Status | null>> = {
      none: { approve: 'approved', reject: 'rejected', revoke: null },
      approved: { approve: null, reject: null, revoke: 'revoked' },
      rejected: { approve: 'approved', reject: null, revoke: null },
      revoked: { approve: 'approved', reject: null, revoke: null },
    }
    for (const [from, row] of Object.entries(table))
      for (const [transition, expected] of Object.entries(row) as [
        AdmissionTransition,
        Status | null,
      ][]) {
        const start = from === 'none' ? null : (from as Status)
        if (expected) assert.equal(resolveNextApprovalStatus(start, transition), expected)
        else {
          const error = thrownBy(() => resolveNextApprovalStatus(start, transition))
          assert.instanceOf(error, E_ADMISSION_INVALID_TRANSITION)
          assert.instanceOf(error, E_ADMISSION_CONFLICT)
          assert.propertyVal(error, 'code', 'E_ADMISSION_INVALID_TRANSITION')
          assert.propertyVal(error, 'status', 409)
          assert.propertyVal(error, 'reason', 'invalid_transition')
        }
      }
  })
})
