// 劇情執行器的進入點：把無視窗外殼接到執行器上。執行器本身（src/）不 import 任何外殼。
import { createHeadlessShell } from '../shell-headless/src/shell.mjs';
import * as runner from './src/runner.mjs';

export const runScenarioFile = (file, opts = {}) => runner.runScenarioFile(file, { createShell: createHeadlessShell, ...opts });
export const runScenario = (doc, opts = {}) => runner.runScenario(doc, { createShell: createHeadlessShell, ...opts });
