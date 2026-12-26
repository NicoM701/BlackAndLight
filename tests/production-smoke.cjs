const next = require('next');
const http = require('node:http');
const sharp = require('sharp');
const assert = require('node:assert/strict');

async function smoke() {
  const app = next({dev:false, hostname:'127.0.0.1'});
  await app.prepare();
  const server = http.createServer(app.getRequestHandler());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = 'http://127.0.0.1:' + server.address().port;
    assert.equal((await fetch(base)).status, 200);
    const url = base + '/api/transform';
    assert.equal((await fetch(url, {method:'POST', body:'invalid'})).status, 400);
    for (const [format, options] of [['jpeg',{}], ['webp',{}], ['png',{}], ['png',{high:true}]]) {
      let image = sharp({create:{width:128,height:96,channels:3,background:'#2784bd'}});
      if (options.high) image = image.toColourspace('rgb16');
      if (format==='jpeg') image = image.withMetadata({orientation:6});
      const data = await image.toFormat(format).toBuffer();
      const form = new FormData();
      form.set('image', new Blob([data], {type:'image/'+format}), 'fixture.'+format);
      const response = await fetch(url,{method:'POST',body:form});
      const result = await response.json();
      assert.equal(response.status,200,result.error);
      const output = await sharp(Buffer.from(result.imageBase64,'base64')).metadata();
      assert.equal(output.format,'png');
      assert.deepEqual([output.width,output.height],format==='jpeg'?[96,128]:[128,96]);
      console.log(format,options.high?'16-bit':'',output.width,output.height);
    }
  } finally {
    server.closeAllConnections();
    server.close();
    await app.close();
  }
}
smoke().then(()=>process.exit(0),err=>{console.error(err);process.exit(1)});
