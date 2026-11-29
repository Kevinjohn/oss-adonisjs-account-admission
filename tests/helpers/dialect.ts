import { testClient } from './test_connection.ts'

export const locksRows = testClient() === 'pg'
