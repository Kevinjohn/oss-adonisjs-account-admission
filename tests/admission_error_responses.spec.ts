import { HttpContextFactory } from '@adonisjs/core/factories/http'
import { ExceptionHandler } from '@adonisjs/core/http'
import { test } from '@japa/runner'
import * as errors from '../src/errors.ts'
import type { AdmissionDecision } from '../src/types.ts'

const decision: AdmissionDecision = {
  admitted: false,
  requirements: { approval: { met: false, status: 'pending', requested: true } },
}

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
      {
        error: new errors.E_ADMISSION_POST_COMMIT({
          kind: 'transaction_and_observer',
          transaction: new Error('private detail'),
          observer: new Error('private detail'),
          notification: { type: 'admission.requested', userId: 1, operationId: 'private' },
        }),
        code: 'E_ADMISSION_POST_COMMIT',
        status: 500,
        message: 'Admission change committed but a follow-up failed',
        details: { committed: true },
      },
    ])
    .run(async ({ assert }, { error, code, status, message, details }) => {
      const ctx = new HttpContextFactory().create()
      ctx.response.type('html')
      await new ExceptionHandler().handle(error, ctx)
      assert.equal(ctx.response.getStatus(), status)
      assert.equal(ctx.response.getHeader('cache-control'), 'no-store')
      assert.equal(ctx.response.getHeader('content-type'), 'application/json; charset=utf-8')
      assert.deepEqual(ctx.response.getBody(), { errors: [{ code, message, ...details }] })

      const translated = Object.assign(new HttpContextFactory().create(), {
        i18n: {
          t: (key: string, data: object, fallback: string) =>
            [key, JSON.stringify(data), fallback].join('|'),
        },
      })
      await new ExceptionHandler().handle(error, translated)
      assert.deepEqual(translated.response.getBody(), {
        errors: [{ code, message: `errors.${code}|{}|${message}`, ...details }],
      })
    })
})
