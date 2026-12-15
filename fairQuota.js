'use strict';

// Short-lived fairness is local to a server process. The database owns the daily cap.
function createReservations(commit, used, now = Date.now) {
  const accounts = new Map(), groups = new Map();
  let queued = 0;
  function debit(id, cost) {
    const t = now();
    for (const [key, a] of accounts) {
      if (t - a.at < 90000) break;
      accounts.delete(key);
    }
    if (!accounts.has(id) && accounts.size >= 20000) return null;
    const a = accounts.get(id) || {at:t, tokens:180};
    a.tokens = Math.min(180, a.tokens + Math.max(0,t-a.at)/500);
    a.at = t;
    accounts.delete(id);
    accounts.set(id,a);
    if (a.tokens < cost) return null;
    a.tokens -= cost;
    return a;
  }
  async function flush(key, group, day, cap) {
    groups.delete(key);
    const jobs = [];
    // One request per actor per round, including concurrent devices on one account.
    while (group.size) {
      for (const [id, q] of group) {
        jobs.push(q.shift());
        if (!q.length) group.delete(id);
      }
    }
    let total = false, accepted = [];
    try {
      let room = cap;
      for (let attempt=0; attempt<3; attempt++) {
        let sum = 0;
        accepted = jobs.filter(job => {
          if (sum + job.cost > room) return false;
          sum += job.cost;
          return true;
        });
        if (!sum) break;
        total = await commit(day, sum, cap);
        if (total !== false) break;
        room = cap - await used(day);
      }
      const ok = new Set(total === false ? [] : accepted);
      for (const job of jobs) job.finish(ok.has(job) ? total : false);
    } catch (err) {
      for (const job of jobs) job.finish(false,err);
    } finally { queued -= jobs.length; }
  }
  return function reserve(id, day, cost, cap, essential=false) {
    if (cost > cap || queued >= 10000) return Promise.resolve(false);
    const account = essential ? null : debit(id,cost);
    if (!essential && !account) return Promise.resolve(false);
    const key = day + '/' + cap;
    return new Promise((resolve,reject) => {
      let group = groups.get(key);
      if (!group) {
        group = new Map();
        groups.set(key,group);
        setTimeout(() => flush(key,group,day,cap), 6);
      }
      if (!group.has(id)) group.set(id,[]);
      queued++;
      group.get(id).push({cost,finish(total,err) {
        if (total === false && account) account.tokens = Math.min(180,account.tokens+cost);
        if (err) reject(err); else resolve(total);
      }});
    });
  };
}
module.exports = {createReservations};
