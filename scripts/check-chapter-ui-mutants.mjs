// Targeted dev-server mutation checks. Isolated source copies, no build/backend.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
const cases = [
  ['navigation-skips-point', 'src/main.tsx', 'pickFromToc(cur.id, pts[pi + 1].id)', 'pickFromToc(cur.id + 1, null)', 'chapter-navigation', '导航未到预期位置 1.4，当前 2'],
  ['markdown-stars', 'src/main.tsx', '[remarkGfm, remarkLinkedStrong]', '[remarkGfm]', 'chapter-navigation', '正文不得露出 Markdown 星号'],
  ['toc-truncated', 'src/style.css', '.dl-toc-sub .dl-toc-text { white-space:normal; overflow:visible; overflow-wrap:anywhere; text-overflow:clip; }', '.dl-toc-sub .dl-toc-text { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }', 'chapter-navigation', '子点长标题须完整换行'],
  ['analysis-closed', 'src/main.tsx', '<details open key=', '<details key=', 'chapter-navigation', '分析默认展开'],
  ['point-inherits-step', 'src/lib/stepMotion.ts', 'const focus = new Set((point == null ? step.focus : point.focus) ?? []);', 'const focus = new Set([...(step.focus ?? []), ...(point?.focus ?? [])]);', 'step-motion', '演示轨道数只能来自当前选择'],
];
const selected = process.argv.slice(2);
const mutations = selected.length ? cases.filter(([name]) => selected.includes(name)) : cases;
assert.ok(mutations.length, '没有匹配的变异');
const temp = await mkdtemp(join(tmpdir(),'turing-ui-mutants-'));
const out = resolve(process.env.MUTANT_OUT || 'run/chapter-ui-mutants');
await mkdir(out, { recursive:true });
const results=[];
try {
  for (const path of ['src','scripts','public','index.html','package.json','vite.config.ts','tsconfig.json']) await cp(path,join(temp,path),{recursive:true});
  await symlink(resolve('node_modules'),join(temp,'node_modules'),'dir');
  for (const [name,file,find,replacement,spec,expected] of mutations) {
    const target=join(temp,file), original=await readFile(target,'utf8');
    assert.ok(original.includes(find), `变异位置消失：${name}`);
    await writeFile(target,original.replace(find,replacement));
    let output='';
    try {
      const status=await new Promise((done,reject)=>{
        const child=spawn(process.execPath,['scripts/check-chapter-ui-dev.mjs',spec],{
          cwd:temp,env:{...process.env,TURING_CLOUD_SYNC:'0',CH1_UI_OUT:join(out,name)},stdio:['ignore','pipe','pipe'],
        });
        child.stdout.on('data',data=>output+=data);child.stderr.on('data',data=>output+=data);
        child.once('error',reject);child.once('exit',done);
      });
      await writeFile(join(out,`${name}.log`),output);
      assert.notEqual(status,0,`测试没有抓住故障：${name}`);
      assert.ok(output.includes(expected),`失败原因不符合预期：${name}，见 ${join(out,`${name}.log`)}`);
      results.push({ name, status:'caught', expected });
      console.log(`CAUGHT ${name}: ${expected}`);
    } finally { await writeFile(target,original); }
  }
  await writeFile(join(out,'results.json'),JSON.stringify(results,null,2)+'\n');
} finally { await rm(temp,{recursive:true,force:true}); }
