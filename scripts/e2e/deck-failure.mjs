import { mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

// Evidence is written before page teardown. Failure to collect it must preserve the spec's assertion.
export async function saveDeckFailure(spec, label, error, details, page) {
  const dir=process.env.E2E_OUT || process.env.OUT || '../review/e2e';
  const copy=basename(process.cwd()), stem=[spec,copy,label,process.pid,Date.now()].join('-');
  const record={spec,copy,label,message:error.message,actual:error.actual,expected:error.expected,...details};
  try {
    await mkdir(dir,{recursive:true});
    const file=join(dir,stem+'.json');
    await writeFile(file,JSON.stringify(record,null,2)+'\n',{flag:'wx'});
    console.error('DECK_FAILURE '+JSON.stringify({spec,copy,file}));
    if (page) {
      try { await page.screenshot({path:join(dir,stem+'.png'),timeout:5000});record.screenshot=stem+'.png'; }
      catch(captureError) { record.screenshotError=captureError.message; }
      await writeFile(file,JSON.stringify(record,null,2)+'\n');
    }
  } catch(captureError) { console.error('deck failure evidence:',captureError.message); }
}
