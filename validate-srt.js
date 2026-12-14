#!/usr/bin/env node
'use strict';

// 双语字幕机械项校验（规则项阻断交付；warning 仅用于源文件异常、规则例外或无法判定项）
// 用法: node validate-srt.js <原名>.en.srt <原名>.zh.srt <原始.srt>
// 退出码: 0 = 规则项通过（warning 需处理）; 1 = 存在违规; 2 = 参数、读取或编码错误

const fs = require('fs');
const path = require('path');

const EN_MAX = 20;
const ZH_MAX = 13; // 中文单行硬上限
const ZH_SOFT_MAX = 11; // 中文单行原则上限，12–13 为特殊允许

const MASKED_FORMS = new Set([
  'f*ck', 'f*cking', 'f*cked', 'f*cker', 'f*cks', "f*ckin'", 'f*ckin',
  'motherf*cker', 'motherf*ckers', 'motherf*cking', "motherf*ckin'", 'motherf*ckin',
  'sh*t', 'sh*tty', 'sh*ts', 'bullsh*t', 'sh*thole', 'sh*thead',
  'b*tch', 'b*tches', 'b*tchy',
  'b*stard', 'b*stards',
  'a*hole', 'a*holes',
  'a*s', 'a*ses', 'dumba*s', 'jacka*s',
  'c*nt', 'c*nts',
  'd*ck', 'd*cks', 'd*ckhead',
]);

const PROFANITY_BASE = new Set([
  'fuck', 'fucking', 'fucked', 'fucker', 'fucks', 'fuckin',
  'motherfucker', 'motherfuckers', 'motherfucking', 'motherfuckin',
  'shit', 'shitty', 'shits', 'bullshit', 'shithole', 'shithead',
  'bitch', 'bitches', 'bitchy',
  'bastard', 'bastards',
  'asshole', 'assholes',
  'ass', 'asses', 'dumbass', 'jackass',
  'cunt', 'cunts',
]);

const DICK_WORDS = new Set(['dick', 'dicks', 'dickhead']);

const TC_RE = /^(\d{2}):(\d{2}):(\d{2}),(\d{3}) --> (\d{2}):(\d{2}):(\d{2}),(\d{3})$/;

function tcToMs(h, m, s, ms) {
  return ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(ms);
}

function readUtf8Text(filePath) {
  const buf = fs.readFileSync(filePath);
  if ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff)) {
    throw new Error(`文件疑似 UTF-16 编码，请转存为 UTF-8: ${filePath}`);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    throw new Error(`文件不是有效的 UTF-8 编码，请转存为 UTF-8: ${filePath}`);
  }
}

function parseSrt(filePath) {
  const text = readUtf8Text(filePath).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = text
    .split(/\n{2,}/)
    .map((b) => b.replace(/\n+$/, ''))
    .filter((b) => b.trim() !== '');

  const entries = [];
  blocks.forEach((block) => {
    const lines = block.split('\n');
    const entry = {
      index: null,
      timeRaw: null,
      startMs: null,
      endMs: null,
      lines: [],
      problems: [],
    };

    let cursor = 0;
    if (/^\s*\d+\s*$/.test(lines[0])) {
      entry.index = parseInt(lines[0].trim(), 10);
      cursor = 1;
    } else {
      entry.problems.push(`缺少条目编号行（首行为 "${lines[0]}"）`);
    }

    if (cursor >= lines.length) {
      entry.problems.push('缺少时间码行与字幕文本');
      entries.push(entry);
      return;
    }

    const m = TC_RE.exec(lines[cursor].trim());
    if (!m) {
      entry.problems.push(`时间码格式非法: "${lines[cursor]}"`);
    } else {
      const [, h1, m1, s1, ms1, h2, m2, s2, ms2] = m;
      if (Number(m1) > 59 || Number(s1) > 59 || Number(m2) > 59 || Number(s2) > 59) {
        entry.problems.push('时间码分/秒超出 0-59');
      }
      entry.timeRaw = lines[cursor].trim();
      entry.startMs = tcToMs(h1, m1, s1, ms1);
      entry.endMs = tcToMs(h2, m2, s2, ms2);
    }

    cursor += 1;
    entry.lines = lines.slice(cursor);
    if (entry.lines.length === 0 || entry.lines.every((l) => l.trim() === '')) {
      entry.problems.push('字幕文本为空');
    }
    entries.push(entry);
  });

  return entries;
}

function checkStructure(entries, maxChars, label, violations, warnings, softMax = 0) {
  if (entries.length === 0) {
    violations.push(`[${label}] 文件无任何条目`);
    return;
  }

  let prevEnd = -Infinity;
  entries.forEach((e, i) => {
    const loc = `[${label} 条目${e.index !== null ? e.index : '?'}]`;
    e.problems.forEach((p) => violations.push(`${loc} ${p}`));

    if (e.index !== null && e.index !== i + 1) {
      violations.push(`${loc} 编号不连续（应为 ${i + 1}，实际 ${e.index}）`);
    }
    if (e.lines.length > 2) {
      violations.push(`${loc} 共 ${e.lines.length} 行，超过 2 行`);
    }
    e.lines.forEach((line, li) => {
      const len = Array.from(line).length;
      if (len > maxChars) {
        violations.push(`${loc} 行${li + 1} 超长 ${len}/${maxChars}: "${line}"`);
      } else if (softMax > 0 && len > softMax) {
        warnings.push(`${loc} 行${li + 1} ${len} 字符，超过原则上限 ${softMax}（12–13 特殊允许，需确认必要性）: "${line}"`);
      }
    });

    if (e.startMs !== null && e.endMs !== null) {
      if (e.endMs <= e.startMs) {
        violations.push(`${loc} 结束时间不晚于开始时间`);
      }
      if (e.startMs < prevEnd) {
        violations.push(`${loc} 与上一条时间重叠或倒序`);
      }
      prevEnd = Math.max(prevEnd, e.endMs);
    }
  });
}

function checkOriginalAnomalies(entries, warnings) {
  const flag = '原始 SRT 结构异常（待确认）';
  let prevEnd = -Infinity;
  entries.forEach((e, i) => {
    const loc = `[原始 条目${e.index !== null ? e.index : '?'}]`;
    e.problems.forEach((p) => warnings.push(`${loc} ${p} —— ${flag}`));
    if (e.index !== null && e.index !== i + 1) {
      warnings.push(`${loc} 编号不连续（应为 ${i + 1}，实际 ${e.index}）—— ${flag}`);
    }
    if (e.startMs !== null && e.endMs !== null) {
      if (e.endMs <= e.startMs) {
        warnings.push(`${loc} 结束时间不晚于开始时间 —— ${flag}`);
      }
      if (e.startMs < prevEnd) {
        warnings.push(`${loc} 时间重叠或倒序 —— ${flag}`);
      }
      prevEnd = Math.max(prevEnd, e.endMs);
    }
  });
}

function checkReadability(entries, label, violations) {
  entries.forEach((e) => {
    const loc = `[${label} 条目${e.index !== null ? e.index : '?'}]`;
    e.lines.forEach((line, li) => {
      if (line.includes('\uFFFD')) {
        violations.push(`${loc} 行${li + 1} 含替换字符/乱码（�）: "${line}"`);
      }
    });
  });
}

function checkMask(entries, violations, warnings) {
  const tokenRe = /[A-Za-z][A-Za-z'\-*]*/g;

  entries.forEach((e) => {
    e.lines.forEach((line, li) => {
      const loc = `[英文 条目${e.index !== null ? e.index : '?'} 行${li + 1}]`;
      const tokens = line.match(tokenRe) || [];
      tokens.forEach((token) => {
        const lower = token.toLowerCase();

        if (token.includes('*')) {
          if (MASKED_FORMS.has(lower)) return;

          // 去连接符后整体命中表中复合词，必须使用连写固定写法
          if (lower.includes('-')) {
            const joined = lower.replace(/-/g, '');
            if (MASKED_FORMS.has(joined)) {
              violations.push(`${loc} 屏蔽复合词应使用连写固定写法 "${joined}": "${token}"`);
              return;
            }
          }

          lower.split(/['\-]/).filter(Boolean).forEach((p) => {
            if (p.includes('*')) {
              const starCount = (p.match(/\*/g) || []).length;
              if (starCount !== 1 || !MASKED_FORMS.has(p)) {
                violations.push(`${loc} 屏蔽写法不在清单: "${token}"`);
              }
            } else if (PROFANITY_BASE.has(p)) {
              violations.push(`${loc} 清单词未屏蔽: "${p}"`);
            } else if (DICK_WORDS.has(p)) {
              warnings.push(`${loc} "dick" 系词需人工确认是否侮辱语/人名: "${p}"`);
            }
          });
          return;
        }

        lower.split(/['\-]/).filter(Boolean).forEach((p) => {
          if (PROFANITY_BASE.has(p)) {
            violations.push(`${loc} 清单词未屏蔽: "${p}"`);
          } else if (DICK_WORDS.has(p)) {
            warnings.push(`${loc} "dick" 系词需人工确认是否侮辱语/人名: "${p}"`);
          }
        });
      });
    });
  });
}

function checkPairing(enEntries, zhEntries, violations) {
  if (enEntries.length !== zhEntries.length) {
    violations.push(`[配对] 英文 ${enEntries.length} 条，中文 ${zhEntries.length} 条，数量不一致`);
  }
  const n = Math.min(enEntries.length, zhEntries.length);
  for (let i = 0; i < n; i++) {
    const a = enEntries[i];
    const b = zhEntries[i];
    if (a.startMs === null || a.endMs === null || b.startMs === null || b.endMs === null) continue;
    if (a.startMs !== b.startMs || a.endMs !== b.endMs) {
      violations.push(`[配对 条目${i + 1}] 时间码不一致: 英 "${a.timeRaw}" / 中 "${b.timeRaw}"`);
    }
  }
}

function checkNaming(enPath, zhPath, originalPath, violations) {
  const enBase = path.basename(enPath);
  const zhBase = path.basename(zhPath);
  if (!/\.en\.srt$/i.test(enBase)) violations.push(`[命名] 英文输出必须以 .en.srt 结尾: ${enBase}`);
  if (!/\.zh\.srt$/i.test(zhBase)) violations.push(`[命名] 中文输出必须以 .zh.srt 结尾: ${zhBase}`);
  const enName = enBase.replace(/\.en\.srt$/i, '');
  const zhName = zhBase.replace(/\.zh\.srt$/i, '');
  if (enName !== zhName) violations.push(`[命名] 中英文件名前缀不一致: "${enName}" / "${zhName}"`);

  if (originalPath) {
    const origBase = path.basename(originalPath);
    const stem = origBase
      .replace(/\.bak\d*$/i, '')
      .replace(/\.srt$/i, '')
      .replace(/\.(en|zh)$/i, '');
    const expectEn = `${stem}.en.srt`;
    const expectZh = `${stem}.zh.srt`;
    if (enBase !== expectEn) violations.push(`[命名] 英文输出应严格为 "${expectEn}"，实际 "${enBase}"`);
    if (zhBase !== expectZh) violations.push(`[命名] 中文输出应严格为 "${expectZh}"，实际 "${zhBase}"`);
  }
}

function buildUnion(entries) {
  const spans = entries
    .filter((e) => e.startMs !== null && e.endMs !== null && e.endMs > e.startMs)
    .map((e) => [e.startMs, e.endMs])
    .sort((a, b) => a[0] - b[0]);
  return spans.reduce((merged, [s, e]) => {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) {
      last[1] = Math.max(last[1], e);
    } else {
      merged.push([s, e]);
    }
    return merged;
  }, []);
}

function isWithinUnion(startMs, endMs, union) {
  return union.some(([s, e]) => startMs >= s && endMs <= e);
}

function subtractUnion(baseUnion, coverUnion) {
  const gaps = [];
  baseUnion.forEach(([s, e]) => {
    let cursor = s;
    coverUnion
      .filter(([cs, ce]) => ce > s && cs < e)
      .sort((a, b) => a[0] - b[0])
      .forEach(([cs, ce]) => {
        if (cs > cursor) gaps.push([cursor, cs]);
        cursor = Math.max(cursor, ce);
      });
    if (cursor < e) gaps.push([cursor, e]);
  });
  return gaps;
}

function msToTc(ms) {
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
}

function checkStructureGuard(enEntries, originalEntries, violations, warnings) {
  const originalDialogueCount = originalEntries.filter(
    (e) => e.startMs !== null && e.endMs !== null && e.endMs > e.startMs,
  ).length;
  if (enEntries.length < originalDialogueCount) {
    violations.push(`[结构守护] 输出条目数 ${enEntries.length} 少于原始对话条目数 ${originalDialogueCount}（疑似并条或静默删条；本工具不代删条目，确需删除须由用户明确指定）`);
  }

  const originalSpans = new Set(
    originalEntries
      .filter((e) => e.startMs !== null && e.endMs !== null)
      .map((e) => `${e.startMs}-${e.endMs}`),
  );
  enEntries.forEach((e) => {
    if (e.startMs === null || e.endMs === null) return;
    const duration = e.endMs - e.startMs;
    if (duration > 0 && duration < 500 && !originalSpans.has(`${e.startMs}-${e.endMs}`)) {
      warnings.push(`[时长 条目${e.index !== null ? e.index : '?'}] 显示时长 ${duration}ms 低于 0.5 秒（拆分母条片段须在简报注明）`);
    }
  });

  const originalUnion = buildUnion(originalEntries);
  if (originalUnion.length === 0) {
    warnings.push('[结构守护] 原始 SRT 无法解析出有效时间码，结构守护已跳过');
    return;
  }

  const outputEntries = enEntries.filter(
    (e) => e.startMs !== null && e.endMs !== null && e.endMs > e.startMs,
  );
  outputEntries.forEach((e) => {
    if (!isWithinUnion(e.startMs, e.endMs, originalUnion)) {
      violations.push(`[结构守护 条目${e.index !== null ? e.index : '?'}] 时间范围超出原始 SRT: ${e.timeRaw}`);
    }
  });

  // 容差吸收拆分时的毫秒取整误差，真实删条缺口远大于此
  const GAP_TOLERANCE_MS = 50;
  subtractUnion(originalUnion, buildUnion(outputEntries))
    .filter(([s, e]) => e - s > GAP_TOLERANCE_MS)
    .forEach(([s, e]) => {
      warnings.push(`[结构守护] 原始时间未被输出覆盖: ${msToTc(s)} --> ${msToTc(e)}（若为有意缺失，须在简报说明对应剧本台词）`);
    });
}

function checkLineWhitespace(entries, label, violations) {
  entries.forEach((e) => {
    e.lines.forEach((line, li) => {
      if (/\s$/.test(line)) {
        violations.push(`[${label} 条目${e.index !== null ? e.index : '?'} 行${li + 1}] 行尾存在空白字符，会占用字符数且易误判超长: "${line}"`);
      }
    });
  });
}

function main() {
  const [enPath, zhPath, originalPath] = process.argv.slice(2);
  if (!enPath || !zhPath || !originalPath) {
    console.error('用法: node validate-srt.js <原名>.en.srt <原名>.zh.srt <原始.srt>（结构守护与严格命名校验需要原始 SRT）');
    process.exit(2);
  }
  for (const p of [enPath, zhPath, originalPath]) {
    if (!fs.existsSync(p)) {
      console.error(`文件不存在: ${p}`);
      process.exit(2);
    }
  }

  let enEntries;
  let zhEntries;
  let originalEntries;
  try {
    enEntries = parseSrt(enPath);
    zhEntries = parseSrt(zhPath);
    originalEntries = parseSrt(originalPath);
  } catch (err) {
    console.error(err.message || String(err));
    process.exit(2);
  }
  const violations = [];
  const warnings = [];

  checkStructure(enEntries, EN_MAX, '英文', violations, warnings, 0);
  checkStructure(zhEntries, ZH_MAX, '中文', violations, warnings, ZH_SOFT_MAX);
  checkReadability(enEntries, '英文', violations);
  checkReadability(zhEntries, '中文', violations);
  checkMask(enEntries, violations, warnings);
  checkPairing(enEntries, zhEntries, violations);
  checkNaming(enPath, zhPath, originalPath, violations);
  checkOriginalAnomalies(originalEntries, warnings);
  checkStructureGuard(enEntries, originalEntries, violations, warnings);
  checkLineWhitespace(enEntries, '英文', violations);
  checkLineWhitespace(zhEntries, '中文', violations);

  console.log('== SRT 机械项校验 ==');
  console.log(`英文: ${path.basename(enPath)}（${enEntries.length} 条）`);
  console.log(`中文: ${path.basename(zhPath)}（${zhEntries.length} 条）`);
  console.log('');

  if (warnings.length) {
    console.log(`⚠ 待确认/例外 ${warnings.length} 项:`);
    warnings.forEach((w) => console.log(`  ${w}`));
    console.log('');
  }

  if (violations.length) {
    console.log(`✗ 违规 ${violations.length} 项（修复后重新运行）:`);
    violations.forEach((v) => console.log(`  ${v}`));
    console.log('');
    console.log('结论: 不通过');
    process.exit(1);
  }

  console.log(`结论: 机械项全部通过${warnings.length ? '（待确认项需处理）' : ''}`);
}

main();
