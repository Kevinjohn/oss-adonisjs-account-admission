import { InvalidArgumentsException } from '@adonisjs/core/exceptions'
import { test } from '@japa/runner'
import * as commands from '../commands/main.ts'
import { defineCommands, type AdmissionCommandName } from '../src/define_commands.ts'

test.group('defineCommands', () => {
  test('uses the standard Ace loader when no commands are excluded', async ({ assert }) => {
    const metadata = await commands.getMetaData()
    const loader = await defineCommands()()
    assert.deepEqual(await loader.getMetaData(), metadata)

    for (const entry of metadata) {
      assert.equal(await loader.getCommand(entry), await commands.getCommand(entry))
    }
  })

  test('omits the selected command from Ace metadata and lookup', async ({ assert }) => {
    const loader = await defineCommands({ exclude: ['admission:revoke'] })()
    const metadata = await commands.getMetaData()
    const available = await loader.getMetaData()

    assert.deepEqual(
      available.map((entry) => entry.commandName),
      ['admission:approve', 'admission:bootstrap', 'admission:grant-invitation']
    )
    for (const entry of metadata) {
      const expected =
        entry.commandName === 'admission:revoke' ? null : await commands.getCommand(entry)
      assert.equal(await loader.getCommand(entry), expected)
    }
  })

  test('can exclude every command registered by the standard Ace loader', async ({ assert }) => {
    const metadata = await commands.getMetaData()
    // Ace types command names as strings, but this loader only registers Admission commands.
    const exclude = metadata.map((entry) => entry.commandName as AdmissionCommandName)
    const loader = await defineCommands({ exclude })()

    assert.deepEqual(await loader.getMetaData(), [])
  })

  test('rejects unknown exclusions when defining the loader', ({ assert }) => {
    assert.throws(
      // @ts-expect-error JavaScript callers can supply names outside the public union.
      () => defineCommands({ exclude: ['admission:unknown'] }),
      InvalidArgumentsException,
      'admission: unknown command admission:unknown in commands.exclude'
    )
  })

  test('rejects repeated exclusions when defining the loader', ({ assert }) => {
    assert.throws(
      () => defineCommands({ exclude: ['admission:revoke', 'admission:revoke'] }),
      InvalidArgumentsException,
      'admission: repeated command admission:revoke in commands.exclude'
    )
  })
})
