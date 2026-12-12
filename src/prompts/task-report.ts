import { renderPrompt } from './render';
import report from './task-report.json';

// Guard 与 /onboard 共用回复格式，由各自的任务指令指定应当 @ 的人。
export function taskReportInstructions(exampleId = report.exampleId): string[] {
  return [report.progress, renderPrompt(report.format, { exampleId })];
}
