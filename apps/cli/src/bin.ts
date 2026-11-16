#!/usr/bin/env node
import { UsageError } from './args.ts'
import { main } from './index.ts'

main(process.argv.slice(2)).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(error instanceof UsageError ? `coridis: ${message}` : message)
  process.exitCode = error instanceof UsageError ? 2 : 1
})
