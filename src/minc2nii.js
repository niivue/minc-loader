#!/usr/bin/env node

import * as fs from 'fs/promises'
import { mnc2nii } from './lib/loader.js'

if (process.argv.length < 3) {
  console.error('Usage: node minc2nii.js <input.mnc>')
  process.exit(1)
}

const inputFile = process.argv[2]
// append rather than overwrite the input when it lacks a .mnc extension
const outputFile = inputFile.replace(/(\.mnc)?$/, '.nii')
const startTime = performance.now()
await fs.writeFile(outputFile, await mnc2nii(await fs.readFile(inputFile)))
console.log(`Converted to ${outputFile} in ${Math.round(performance.now() - startTime)}ms`)
