const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const root = path.join(__dirname,'..','src');
const read = name => fs.readFileSync(path.join(root,name),'utf8');
const embedded = JSON.stringify(JSON.parse(read('example.json'))).replaceAll('<','\\u003c');
const serviceExample = JSON.stringify(JSON.parse(read('service-example.json'))).replaceAll('<','\\u003c');
const requestExample = JSON.stringify(JSON.parse(read('request-example.json'))).replaceAll('<','\\u003c');
const script = source => '<script>\n' + source.replace(/<\/script/gi, '<\\/script') + '\n</script>';
let html = read('index.html').replace(/<link rel="stylesheet" href="([^"]+)">/g, (_, name) => '<style>\n' + read(name) + '\n</style>');
const examples = 'window.DemoExample = ' + embedded + ';\nwindow.ServiceExample = ' + serviceExample +
  ';\nwindow.RequestExample = ' + requestExample + ';\n';
html = html.replace(/<script src="([^"]+)"><\/script>/g, (_, name) => script((name === 'adapter.js' ? examples : '') + read(name)));
const context = vm.createContext({window:{}});
for (const name of ['data.js','adapter.js','online-request.js','online-calibration.js','flow.js','flow-view.js','details.js','app.js']) {
  new vm.Script(read(name),{filename:name});
}
for (const name of ['data.js','adapter.js']) vm.runInContext(read(name),context);
const cases = context.window.PredictData.cases;
assert.ok(cases.length >= 7 && cases.every(r => r.groups.length));
const sample = JSON.parse(embedded);
const subjectCode = /^主体[甲乙丙丁戊己庚辛壬癸]$/u;
assert.ok(cases.every(item => subjectCode.test(item.subject)), 'Expected anonymous case subjects');
assert.ok(subjectCode.test(sample.project.subject), 'Expected an anonymous snapshot subject');
for (const name of ['style.css','details.css','flow-view.css']) {
  const colors = read(name).matchAll(/#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})(?![\w-])/gi);
  for (const [,hex] of colors) {
    const value = hex.length <= 4 ? Array.from(hex, digit => digit + digit).join('') : hex;
    const [r,g,b] = value.toLowerCase().match(/../g);
    assert.ok(r === g && g === b, name + ': expected grayscale ' + hex);
  }
}
const evaluate = p => context.window.PredictAdapter.evaluate(p);
assert.equal(evaluate(sample).probability,40);
for (const change of [
  p=>p.calibration.rows[0].n=0,
  p=>p.calibration.published_at='2027-01-01T00:00:00Z',
  p=>p.window_days=30,
  p=>p.special_candidates[0].review='excluded',
  p=>p.snapshot.assets[0].available_at='2027-01-01T00:00:00Z'
]) {
  const p=structuredClone(sample);change(p);assert.equal(evaluate(p).probability,null);
}
assert.ok(!html.includes('<script src='));
fs.writeFileSync(path.resolve(__dirname,'../index.html'),html);
console.log('Verified standalone demo, '+cases.length+' cases and 6 computation scenarios.');
