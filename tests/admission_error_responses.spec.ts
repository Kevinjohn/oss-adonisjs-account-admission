import { HttpContextFactory } from '@adonisjs/core/factories/http'
import { ExceptionHandler } from '@adonisjs/core/http'
import { test } from '@japa/runner'
import * as errors from '../src/errors.ts'
import type { AdmissionDecision, AdmissionPostCommitCause } from '../src/types.ts'

const decision: AdmissionDecision = {
  admitted: false,
  requirements: { approval: { met: false, status: 'pending', requested: true } },
}

const notification = { type: 'admission.requested', userId: 1, operationId: 'private' } as const
const postCommitCauses: AdmissionPostCommitCause[] = [
  { kind: 'transaction', transaction: new Error('private detail') },
  { kind: 'observer', observer: new Error('private detail'), notification },
  {
    kind: 'transaction_and_observer',
    transaction: new Error('private detail'),
    observer: new Error('private detail'),
    notification,
  },
]

test.group('Admission error responses', () => {
  test('{code} answers {status} with no-store and the errors body')
    .with([
      {
        error: new errors.E_ADMISSION_REQUIRED(structuredClone(decision)),
        code: 'E_ADMISSION_REQUIRED',
        status: 403,
        message: 'Admission is required',
        details: { decision },
      },
      {
        error: new errors.E_ADMISSION_FORBIDDEN(),
        code: 'E_ADMISSION_FORBIDDEN',
        status: 403,
        message: 'Access denied',
      },
      {
        error: new errors.E_ADMISSION_INVALID_LIST_QUERY('Invalid admission cursor'),
        code: 'E_ADMISSION_INVALID_LIST_QUERY',
        status: 422,
        message: 'Invalid admission cursor',
      },
      {
        error: new errors.E_ADMISSION_INVALID_TRANSITION('Cannot approve this account'),
        code: 'E_ADMISSION_INVALID_TRANSITION',
        status: 409,
        message: 'Cannot approve this account',
      },
      ...postCommitCauses.map((cause) => ({
        error: new errors.E_ADMISSION_POST_COMMIT(cause),
        code: 'E_ADMISSION_POST_COMMIT',
        status: 500,
        message: 'Admission change committed but a follow-up failed',
        details: { committed: true },
      })),
    ])
    .run(async ({ assert }, { error, code, status, message, details }) => {
      const i18n = {
        t: (key: string, data: object, fallback: string) =>
          [key, JSON.stringify(data), fallback].join('|'),
      }
      const expected = [
        { extra: {}, text: message },
        { extra: { i18n }, text: `errors.${code}|{}|${message}` },
      ]
      for (const { extra, text } of expected) {
        const ctx = Object.assign(new HttpContextFactory().create(), extra)
        ctx.request.request.headers.accept = 'text/html'
        ctx.response.type('html').header('Cache-Control', 'public')
        await new ExceptionHandler().handle(error, ctx)
        assert.equal(ctx.response.getStatus(), status)
        assert.equal(ctx.response.getHeader('cache-control'), 'no-store')
        assert.equal(ctx.response.getHeader('content-type'), 'application/json; charset=utf-8')
        assert.deepEqual(ctx.response.getBody(), { errors: [{ code, message: text, ...details }] })
      }
    })
})
