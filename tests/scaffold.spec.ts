import { test } from '@japa/runner'
import type Configure from '@adonisjs/core/commands/configure'
import { configure, stubsRoot } from '../index.ts'

test.group('Package scaffold', () => {
  test('exports configure and stubsRoot', async ({ assert }) => {
    assert.isString(stubsRoot)
    assert.isFunction(configure)
    await configure({} as Configure)
  })
})
