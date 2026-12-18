import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProjectFileDTO, ToolEventDTO } from '@teachcub/shared';
import {
  extractDeliverableNamesFromToolEvents,
  extractInlineFileRef,
  findMatchingProjectFile,
  formatDeliverableSize,
  resolveMessageDeliverables
} from '../src/utils/deliverables';

test('extractInlineFileRef recognizes real deliverable filenames and rejects code identifiers', () => {
  assert.equal(
    extractInlineFileRef('2026级新能源汽车技术专业人才培养方案.md'),
    '2026级新能源汽车技术专业人才培养方案.md'
  );
  assert.equal(extractInlineFileRef('courses.json'), 'courses.json');
  assert.equal(extractInlineFileRef('2025级…（基准稿）.md'), '2025级…（基准稿）.md');
  assert.equal(extractInlineFileRef('./outputs/汇总表.xlsx'), '汇总表.xlsx');
  assert.equal(extractInlineFileRef('package.json'), 'package.json');

  // Must reject code identifiers, URLs, and non-file symbols
  assert.equal(extractInlineFileRef('meta.grade'), null);
  assert.equal(extractInlineFileRef('merge_plan'), null);
  assert.equal(extractInlineFileRef('console.log'), null);
  assert.equal(extractInlineFileRef('res.json'), null);
  assert.equal(extractInlineFileRef('https://example.com/a.md'), null);
  assert.equal(extractInlineFileRef('line1\nline2.md'), null);
});

test('findMatchingProjectFile handles exact, case-insensitive, path prefix, and ellipsis matches', () => {
  const files: ProjectFileDTO[] = [
    {
      id: 'f1',
      projectId: 'p1',
      name: '2026级新能源汽车技术专业人才培养方案.md',
      mimeType: 'text/markdown',
      ext: 'MD',
      sizeBytes: 66048,
      updatedAt: '2026-12-17T00:00:00Z'
    },
    {
      id: 'f2',
      projectId: 'p1',
      name: 'courses.json',
      mimeType: 'application/json',
      ext: 'JSON',
      sizeBytes: 4210,
      updatedAt: '2026-12-17T00:00:00Z'
    },
    {
      id: 'f3',
      projectId: 'p1',
      name: '2025级新能源汽车技术专业人才培养方案（基准稿）.md',
      mimeType: 'text/markdown',
      ext: 'MD',
      sizeBytes: 64120,
      updatedAt: '2026-12-17T00:00:00Z'
    }
  ];

  assert.equal(findMatchingProjectFile(files, 'courses.json')?.id, 'f2');
  assert.equal(findMatchingProjectFile(files, './COURSES.JSON')?.id, 'f2');
  assert.equal(findMatchingProjectFile(files, '2025级…（基准稿）.md')?.id, 'f3');
  assert.equal(findMatchingProjectFile(files, '2025级...（基准稿）.md')?.id, 'f3');
  assert.equal(findMatchingProjectFile(files, '不存在.docx'), undefined);
});

test('resolveMessageDeliverables falls back to historical toolEvents and enriches from projectFiles', () => {
  const projectFiles: ProjectFileDTO[] = [
    {
      id: 'f_md',
      projectId: 'proj_1',
      name: '2026级新能源汽车技术专业人才培养方案.md',
      mimeType: 'text/markdown',
      ext: 'MD',
      sizeBytes: 66048,
      updatedAt: '2026-12-17T00:00:00Z'
    },
    {
      id: 'f_json',
      projectId: 'proj_1',
      name: 'courses.json',
      mimeType: 'application/json',
      ext: 'JSON',
      sizeBytes: 4096,
      updatedAt: '2026-12-17T00:00:00Z'
    }
  ];

  const toolEvents: ToolEventDTO[] = [
    {
      toolCallId: 't1',
      toolName: 'write_project_file',
      summary: '写入文件',
      status: 'done',
      resultPreview: '已写入项目文件「_tmp_scratch.json」（100 字节）'
    },
    {
      toolCallId: 't2',
      toolName: 'run_project_script',
      summary: '运行脚本',
      status: 'done',
      resultPreview:
        '脚本执行成功\n\n【已自动同步到项目的文件】\n- 2026级新能源汽车技术专业人才培养方案.md（MD，66048 字节）\n- courses.json（JSON，4096 字节）'
    }
  ];

  assert.deepEqual(extractDeliverableNamesFromToolEvents(toolEvents), [
    '2026级新能源汽车技术专业人才培养方案.md',
    'courses.json'
  ]);

  const resolved = resolveMessageDeliverables({
    attachments: [],
    toolEvents,
    fallbackProjectId: 'proj_1',
    projectFiles
  });
  assert.equal(resolved.length, 2);
  assert.equal(resolved[0]?.fileId, 'f_md');
  assert.equal(resolved[0]?.sizeBytes, 66048);
  assert.equal(resolved[1]?.fileId, 'f_json');
  assert.equal(formatDeliverableSize(66048), '64.5 KB');
});
