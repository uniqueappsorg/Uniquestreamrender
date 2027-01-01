'use strict';
// Run with node --test admin.test.js. The service gets a fresh SQLite database and no production credentials.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WebSocket } = require('ws');
const { randomBytes } = require('node:crypto');

test('admin controls, shared budget and open rooms', {timeout: 15000}, async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'unique-admin-'));
  const password = randomBytes(24).toString('hex');
  const port = 20000 + Math.floor(Math.random() * 20000);
  const google = path.join(cwd, 'fake-google.cjs');
  fs.writeFileSync(google, `
    const realNow=Date.now;
    Date.now=()=>realNow()+(require('fs').existsSync('advance')?900001:0);
    global.fetch = async (url, options) => {
      if (url === 'https://openidconnect.googleapis.com/v1/userinfo')
        return Response.json({sub:'google-1', email:'creator@example.org', email_verified:true});
      if (url === 'https://oauth2.googleapis.com/tokeninfo')
        return Response.json({sub:'google-1', aud:options.body.get('access_token'), expires_in:3600});
      throw Error('Unexpected external request');
    };`);
  const server = spawn(process.execPath, ['--require', google, path.join(__dirname, 'server.js')], {
    cwd, env: { GOOGLE_ANDROID_CLIENT_IDS: 'android-test', NODE_PATH: process.env.NODE_PATH, PORT: String(port), ADMIN_PASSWORD: password, DB_PATH: './test.db' },
    stdio: ['ignore', 'pipe', 'inherit']
  });
  t.after(() => { server.kill(); fs.rmSync(cwd, {recursive:true, force:true}); });
  await once(server.stdout, 'data');
  const origin = 'http://127.0.0.1:' + port;
  const endpoint=origin+'/api/admin/session';
  const headers={'Content-Type':'application/json','X-US-Admin':'1','X-Forwarded-Proto':'https'};
  const login=secret=>fetch(endpoint,{method:'POST',headers,body:JSON.stringify({password:secret})});
  assert.equal((await login('invalid')).status,401);
  const result=await login(password);
  assert.equal(result.status,204);
  const cookie=result.headers.get('set-cookie');
  for(const attr of ['Max-Age=900','HttpOnly','Secure','SameSite=Strict','Path=/api/admin']) assert.ok(cookie.includes(attr));
  const signed={...headers,Cookie:cookie.split(';')[0]};
  const refresh=()=>fetch(origin+'/api/admin/state',{headers:signed});
  const first=Number((await refresh()).headers.get('x-session-remaining'));
  assert.ok(first>0 && first<=900000);
  assert.ok(Number((await refresh()).headers.get('x-session-remaining'))<=first);
  assert.equal((await fetch(endpoint,{method:'DELETE',headers:{Cookie:signed.Cookie}})).status,403);
  assert.equal((await fetch(origin+'/api/admin/state',{headers:{...headers,Authorization:'Bearer '+password}})).status,401);
  const call = async (route, token = password, data, expected = 200) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/${route}`, {
      method: !data ? 'GET' : route === 'admin/config' ? 'PUT' : 'POST',
      headers: token===password?signed:{ ...headers,Authorization:'Bearer '+token },
      body: JSON.stringify(data)
    });
    const json = await res.json();
    assert.equal(res.status, expected, JSON.stringify(json));
    return json;
  };
  const db = new (require('better-sqlite3'))(path.join(cwd,'test.db'));
  t.after(() => db.close());
  function existing(id, google) {
    const token = randomBytes(24).toString('hex');
    db.prepare('INSERT INTO users(id,name,google_sub,avatar,created_at) VALUES(?,?,?,?,?)').run(id,id,google,'https://lh3.googleusercontent.com/test',Date.now());
    db.prepare('INSERT INTO sessions(token,user_id,created_at) VALUES (?,?,?)').run(token,id,Date.now());
    return {user:{id},token};
  }
  const saveEntry=body=>fetch(origin+'/api/admin/funding',{method:'PUT',headers:signed,body:JSON.stringify(body)});
  const ledger=()=>fetch(origin+'/api/funding').then(r=>r.json());
  const gift={type:'donation',amount:9050,date:'2026-12-01',name:'Donor',note:'private',category:'Server',published:true};
  assert.equal((await saveEntry({...gift,amount:-1})).status,400);
  assert.equal((await saveEntry({...gift,date:'2026-02-30'})).status,400);
  const receipt=await (await saveEntry(gift)).json();
  assert.deepEqual((await ledger()).entries,[]);
  const verified={...gift,...receipt,verified:true};
  assert.equal((await saveEntry(verified)).status,200);
  assert.equal((await saveEntry(verified)).status,409);
  const anon=(await ledger()).entries;
  assert.equal(anon[0].name,'Anonymous');
  assert.equal(anon[0].note,'');
  assert.equal((await saveEntry({...verified,rev:2,consent:true})).status,200);
  assert.equal((await ledger()).entries[0].name,'Donor');
  assert.equal((await saveEntry({...verified,rev:3,archived:true})).status,200);
  assert.equal((await ledger()).entries.length,0);
  assert.equal((await fetch(origin+'/api/admin/funding')).status,403);
  await call('auth/guest','',{},403);
  const {token}=existing('owner','owner-google');
  const other=existing('legacy',null);
  await call('rooms',other.token,{},403);
  await call('admin/resources',token,undefined,401);
  const metrics=await call('admin/resources');
  assert.equal(metrics.storage.mode,'SQLite');
  assert.equal(metrics.voice.configured,false);
  const expired=existing('expired','inactive');
  db.prepare('UPDATE sessions SET created_at=1 WHERE token=?').run(expired.token);
  await call('account',expired.token,undefined,401);
  db.prepare('UPDATE sessions SET created_at=? WHERE token=?').run(Date.now()-7200000,token);
  await call('account',token);
  assert.ok(db.prepare('SELECT last_active_at FROM sessions WHERE token=?').get(token).last_active_at);

  await call('admin/state', token, undefined, 401);
  await call('admin/usage',token,undefined,401);
  const at=Date.now();
  const snapshot={sid:require('node:crypto').randomUUID(),seq:2,start:at-50000,at,liveMs:49000,state:'live',
    counts:{chatMode:1,subEligible:3,subAdded:2,subRepeat:1,subFetched:5,subOld:2,drawMs:150,drawSamples:3,reserveMs:160,reserveSamples:2,incoming:8,empty:2,peakMps:6,last60:8,displayed:4,uiBatches:2,priorityShown:1,uiSkipped:3},methods:{'subscriptions.list':[1,0,20,0,1,0,0,0,0,0,0,0,0,0,0],'liveChatMessages.list':[4,1,100,1,4,0,0,0,0,0,0,0,0,0,0]}};
  await call('youtube/usage',token,{...snapshot,counts:{chatText:'private'}},400);
  await call('youtube/usage',token,{...snapshot,methods:{'channels.list':[1]}},400);
  await call('youtube/usage',token,snapshot);
  await call('youtube/usage',token,snapshot);
  await call('youtube/usage',token,{...snapshot,seq:1,counts:{incoming:1}});
  const report=await call('admin/usage');
  assert.equal(report.active,1);
  assert.equal(report.counts.subAdded,2);
  assert.equal(report.counts.recentStream,1);
  assert.equal(report.units,21);
  assert.equal(report.counts.drawMs,150);
  assert.equal(report.counts.reserveSamples,2);
  assert.equal(report.counts.incoming,8);
  assert.equal(report.counts.last60,8); assert.equal(report.history[0].displayed,4); assert.equal(report.counts.peakMps,6);
  assert.equal(report.calls.find(row => row.method === 'liveChatMessages.list').p99UpperMs,50);
  await call('admin/usage',password,{date:report.to,units:9865});
  assert.equal((await call('admin/usage')).official[0].units,9865);
  await call('youtube/usage',token,{...snapshot,seq:3,state:'ended'});
  assert.equal((await call('admin/usage')).active,0);
  assert.equal((await call('config')).config.youtubeSubscriberNamesMinutes,5);
  const ads = (await call('admin/config', password, {adsEnabled:false,adsBanner:false,adsSplashSeconds:99,adsHours:99,adsEvery:0,adsDuration:0,adsCooldown:0})).config;
  assert.equal(ads.adsEnabled,false);
  assert.equal(ads.adsHours,24);
  assert.equal(ads.adsSplashSeconds,5);
  assert.equal((await call('admin/config',password,{adsSplashSeconds:0})).config.adsSplashSeconds,0);
  assert.equal(ads.adsEvery,1);
  assert.equal(ads.adsDuration,0);
  assert.equal(ads.adsCooldown,0);
  assert.equal((await call('config')).config.adsBanner,false);
  assert.equal(ads.adsRecorderBanner,true);
  assert.equal(ads.adsRecordingStop,true);
  await call('admin/config',password,{adsRecorderBanner:false,adsExit:false});
  const firstAds = (await call('config')).config;
  assert.equal(firstAds.adsRecorderBanner,false);
  assert.equal(firstAds.adsRecordingStop,true);
  await call('admin/config',password,{adsRecorderBanner:true,adsRecordingStop:false});
  const secondAds = (await call('config')).config;
  assert.equal(secondAds.adsRecorderBanner,true);
  assert.equal(secondAds.adsRecordingStop,false);
  assert.equal(secondAds.adsBanner,false);
  assert.equal(secondAds.adsExit,false);
  const timing = (await call('admin/config',password,{youtubeSubscriberNamesMinutes:0,youtubeSubscriberOverlapMinutes:45,youtubeReconnectGapMs:3000,youtubeStreamMinimumMs:18000,
    youtubeStreamRetryMinutes:90,youtubeChatBackoffMinutes:9,youtubeQuotaRetryMinutes:2,
    youtubeSubscriberBackoffMinutes:8,youtubeQuietChat:[[3,35],[0,500]]})).config;
  assert.equal(timing.youtubeStreamRetryMinutes,60);
  assert.equal(timing.youtubeSubscriberOverlapMinutes,45);
  assert.equal(timing.youtubeReconnectGapMs,3000);
  assert.equal(timing.youtubeStreamMinimumMs,18000);
  assert.deepEqual(timing.youtubeQuietChat,[[3,35],[1,300],[5,45],[10,60]]);
  assert.equal((await call('youtube/quota/reserve',token,{kind:'subscriber_names'})).allowed,false);
  assert.deepEqual((await call('config')).config,timing);
  const {config} = await call('admin/config', password, {
    youtubeSubscriberNamesMinutes: 7, youtubeViewerPollIntervalMs: 25000, youtubeSubscriberPollIntervalMs: 15000,
    youtubeSubscriberStatsEnabled: false, youtubeChatQuotaBudget: 100, youtubeChatSendUnits: 100
  });
  assert.equal(config.youtubeViewerPollIntervalMs, 25000);
  assert.equal(config.youtubeSubscriberPollIntervalMs, 15000);
  const reserve = async kind => (await call('youtube/quota/reserve', token, {kind})).allowed;
  assert.equal(await reserve('subscriber_poll'), false);
  const version = (await call('config')).updatedAt;
  const compact = await call('youtube/quota/reserve', token, {kind:'subscriber_names',configVersion:version});
  assert.equal(compact.allowed,false);
  assert.equal(compact.chatTiming,true);
  assert.equal(compact.config,undefined);
  assert.equal((await call('youtube/quota/reserve', token, {kind:'subscriber_names',configVersion:version-1})).config.youtubeSubscriberNamesMinutes,7);
  await call('youtube/quota/reserve',token,{kind:'subscriptions.list'},400);
  assert.equal(config.youtubeChatBackoffMinutes,9);
  const multi = await call('youtube/quota/reserve', token, {kind:'chat_send', count:2});
  assert.equal(multi.allowed, false);
  await call('youtube/quota/reserve', token, {kind:'chat_send', count:0}, 400);
  await call('admin/config', password, {youtubeSubscriberStatsEnabled:true});
  for (const op of ['subscriber_poll', 'viewer_poll', 'chat_poll', 'chat_lookup']) assert.ok(await reserve(op));
  assert.equal(await reserve('chat_send'), false);
  assert.equal(config.youtubeStreamListEnabled, true);
  const {code} = await call('rooms', token, {isPublic:false});
  const state = await call('admin/state');
  assert.equal(state.quota.used, 8);
  assert.equal(await reserve("subscriber_names"), true);
  assert.equal((await call("admin/state")).quota.used, 9);
  assert.equal(state.rooms[0].code, code);
  assert.equal(state.rooms[0].members, 0);
  assert.ok(state.quota.resetsAt > Date.now());
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {headers: {Authorization:'Bearer ' + token}});
  await once(ws, 'open');
  const event = type => new Promise(resolve => ws.on('message', m => {
    if (JSON.parse(m).t === type) resolve(JSON.parse(m));
  }));
  const joined = event('joined');
  const history = 'rooms/'+code+'/messages';
  await call(history,token,undefined,403);
  ws.send(JSON.stringify({t:'join', room:code,avatarVersions:true}));
  const member=(await joined).you;
  assert.equal(member.avatar,undefined);
  assert.equal(member.avatarVersion.length,64);
  const photo=await call('rooms/'+code+'/avatar/owner',token);
  assert.equal(photo.version,member.avatarVersion);
  const chat=event('chat');
  ws.send(JSON.stringify({t:'chat',text:'Hello'}));
  await chat;
  assert.equal((await call(history,token)).length,1);
  const outsider=existing('outside','outside-google');
  await call(history,outsider.token,undefined,403);
  await call('rooms/'+code+'/avatar/owner',outsider.token,undefined,403);

  assert.equal((await call('admin/state')).rooms[0].members, 1);
  await call('admin/rooms/' + code + '/close', token, {}, 401);
  const closed = event('room_closed');
  await call('admin/rooms/' + code + '/close', password, {});
  await closed;
  await call(history,token,undefined,403);
  assert.equal(db.prepare('SELECT count(*) n FROM messages WHERE room_code=?').get(code).n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM rooms WHERE code=?').get(code).n,0);
  assert.equal((await call('admin/state')).rooms.length, 0);
  await call('rooms/' + code, token, undefined, 404);


  for (const route of ['/', '/about', '/privacy', '/help', '/contact', '/terms', '/licenses', '/licences', '/delete-account', '/support']) {
    const page = await fetch(origin + route);
    assert.equal(page.status,404,route);
  }
  for(const route of ['/admin','/admin/']){
    assert.match(await (await fetch(origin+route)).text(),/admin\/app\.js/);
  }
  for(const file of ['/admin/app.js','/admin/styles.css','/admin/mark.svg','/health']){
    assert.equal((await fetch(origin+file)).status,200,file);
  }
  for(const file of ['/assets/mark.svg','/admin/app.jsx']){
    assert.equal((await fetch(origin+file)).status,404,file);
  }
  db.prepare('UPDATE youtube_quota_usage SET units=80').run();
  assert.equal(await reserve("subscriber_names"), false);
  assert.equal(await reserve('subscriber_poll'), false);
  assert.equal(await reserve('viewer_poll'), false);
  assert.equal(await reserve('chat_poll'), true);
  assert.ok(await reserve('liveBroadcasts.insert'));

  db.prepare('UPDATE youtube_quota_usage SET units=98').run();
  assert.equal(await reserve('chat_poll'),false);
  assert.ok(await reserve('liveBroadcasts.transition'));
  const big = await call('admin/config', password, {youtubeChatQuotaBudget:5000000});
  assert.equal(big.config.youtubeChatQuotaBudget, 5000000);
  const before=(await call('admin/state')).quota.used;
  for(const kind of ['liveChatMessages.delete','liveChatBans.insert','liveChatBans.delete',
    'liveChatModerators.insert','liveChatModerators.delete','liveChatModerators.list']){
    const blocked=await call('youtube/quota/reserve',token,{kind});
    assert.equal(blocked.allowed,false);
    assert.equal(blocked.reason,'unsupported_operation');
  }
  assert.equal((await call('admin/state')).quota.used,before);
  assert.equal(await reserve('chat_send'),true);
  assert.equal(await reserve('chat_poll'),true);
  const oldReport={...snapshot,seq:4,state:'ended',methods:{'liveChatMessages.delete':[3,0,120,0,3,0,0,0,0,0,0,0,0,0,0]}};
  await call('youtube/usage',token,oldReport);
  assert.equal((await call('admin/usage')).units,60);

  const account = await call('account', token);
  const remove = (key, id) => fetch(origin + '/api/account', {
    method:'DELETE', headers:{ Authorization:'Bearer ' + key, 'Content-Type':'application/json' },
    body: JSON.stringify({confirm:'DELETE', accountId:id})
  });
  assert.equal((await remove(other.token,account.id)).status,400);
  assert.equal((await remove('',account.id)).status,401);
  const owned = await call('rooms',token,{isPublic:true});
  assert.equal(owned.isPublic, false);
  assert.equal(db.prepare("SELECT is_public FROM rooms WHERE code=?").get(owned.code).is_public, 0);
  // Simulate a legacy room marked public before the private-only rollout.
  db.prepare("UPDATE rooms SET is_public=1 WHERE code=?").run(owned.code);
  await call('rooms',other.token,undefined,403);
  assert.equal((await call("rooms/mine",token)).find(r => r.code === owned.code).isPublic, false);
  assert.deepEqual(await call('rooms',token), []);
  assert.ok((await call('rooms/mine',token)).some(r => r.code === owned.code));
  const insert = db.prepare('INSERT INTO messages(room_code,user_id,name,text,ts) VALUES (?,?,?,?,?)');
  insert.run(owned.code,other.user.id,'Other','Room history',Date.now());
  insert.run('OLD',account.id,'Guest','Own message',Date.now());
  insert.run('OLD',other.user.id,'Other','Unrelated',Date.now());
  assert.equal((await remove(token,account.id)).status,200);
  assert.equal((await call('admin/usage')).history.length,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM users WHERE id=?').get(account.id).n,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM sessions WHERE user_id=?').get(account.id).n,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM rooms WHERE host_id=?').get(account.id).n,0);
  assert.deepEqual(db.prepare('SELECT text FROM messages').all(), [{text:'Unrelated'}]);
  await call('account',token,undefined,401);
  await call('rooms/' + owned.code,other.token,undefined,403);
  assert.equal((await call('account',other.token)).id,other.user.id);

  await call('youtube/oauth/start', other.token, {}, 403);
  await call('auth/google', other.token, {accessToken:'wrong-client'}, 401);
  const profile = await call('auth/google',other.token,{accessToken:'android-test'});
  assert.equal(profile.user.id,other.user.id);
  await call('account',other.token,undefined,401);
  assert.equal((await call('account',profile.token)).email, 'creator@example.org');
  const second = await call('auth/google','',{accessToken:'android-test'});
  assert.equal(second.user.id,profile.user.id);
  assert.equal((await remove(profile.token, profile.user.id)).status,200);
  await call('account',second.token,undefined,401);
  const guest = existing('legacy2',null);
  const logout = await fetch(origin + '/api/session', {
    method:'DELETE', headers:{Authorization:'Bearer ' + guest.token}
  });
  assert.equal(logout.status,200);
  await call('account',guest.token,undefined,401);
  assert.equal((await fetch(endpoint,{method:'DELETE',headers:signed})).status,204);
  assert.equal((await refresh()).status,401);
  signed.Cookie=(await login(password)).headers.get('set-cookie').split(';')[0];
  assert.equal((await refresh()).status,200);
  fs.writeFileSync(path.join(cwd,'advance'),'1');
  assert.equal((await refresh()).status,401);
});
