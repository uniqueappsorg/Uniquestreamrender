'use strict';
const express = require('express');
const path = require('node:path');
const email = 'uniqueappsorg@gmail.com';
const contact = '<a href="mailto:' + email + '">' + email + '</a>';
const revoke = '<a href="https://myaccount.google.com/connections">Google Account connections</a>';
const yt = '<a href="https://www.youtube.com/t/terms">YouTube Terms of Service</a>';
const brand = '<a class="brand" href="/"><svg aria-hidden="true" viewBox="0 0 325 300"><image href="/assets/logo.png" width="1616" height="300"/></svg>UniqueStream</a>';
const pages = {
  help: ['Help centre', 'Your first stream', [
    ['01   Connect your channel', 'In Settings, sign in to your Google profile. Open Platforms, choose YouTube and grant access to the channel you want to use. Check that live streaming is enabled on that channel.'],
    ['02   Prepare a private test', 'Choose your title, visibility and audience. Select Private for your first test. Turn on Do Not Disturb and close apps that might show personal information.'],
    ['03   Check your audio', 'Allow microphone access for commentary. Some games and calls restrict audio capture. Make a short local recording and play it back with headphones.'],
    ['04   Start and stop', 'Start the stream and approve Android screen sharing. Use the floating controls to mute your mic or end the stream. Confirm the broadcast has ended in YouTube Studio.'],
    ['Chat missing or delayed?', 'Check that live chat is enabled for the broadcast. Audience settings, network delays and API limits can affect chat. Check YouTube Studio if the overlay stops updating.'],
    ['Stream keeps reconnecting?', 'Try a stable connection and lower the video bitrate or resolution. If the issue continues, <a href="/contact">send a support request</a>.']
  ]],
  contact: ['Support', 'Talk to Unique Apps', [
    ['App support', 'Email ' + contact + ' with your device model, Android version, UniqueStream version and what happened. Include the time of the issue and your time zone.'],
    ['Privacy and account help', 'For access, correction or deletion requests, use the same address. See <a href="/delete-account">account deletion</a> for verification details.'],
    ['Keep your details safe', 'Remove private content from screenshots. Never send passwords, stream keys, sign-in codes or access tokens.']
  ]],
  'delete-account': ['Account support', 'Delete your account', [
    ['In UniqueStream', 'End your live stream and leave any Talk Room. Open Settings → Edit profile → Delete account. Review the account shown, type DELETE and confirm. This cannot be undone.'],
    ['Without the app', 'Use your registered email to <a href="mailto:' + email + '?subject=Delete%20my%20UniqueStream%20account">request account deletion</a> from ' + contact + '. Include your UniqueStream display name. For guest accounts, include your account ID if available. We must verify ownership before removing data.'],
    ['What is removed', 'Your UniqueStream profile, sessions, stored YouTube connection, messages you sent and rooms you own with their chat history are removed from the active service. Aggregate daily quota counts have no account identifier.'],
    ['What stays', 'Your Google account, channel, YouTube videos, YouTube chat and local recordings remain. Manage Google access at ' + revoke + '. Uninstalling the app alone does not delete server data.']
  ]],
  privacy: ['Effective 14 December 2026', 'Privacy policy', [
    ['Who runs UniqueStream?', 'Unique Apps provides this Android streaming app and its supporting services. Contact ' + contact + ' about privacy or your data.'],
    ['Accounts and sign-in', 'We use your Google identifier, profile name, email and photo to sign you in and display your profile. We store account details and session credentials on the server. Device preferences and credentials are also stored locally. Google passwords are not requested by UniqueStream.'],
    ['YouTube API Services', 'With your permission, UniqueStream uses YouTube API Services to access channel information, manage broadcasts, read and send chat, and display statistics. The server stores encrypted refresh tokens for connected channels. Google handles data under the <a href="https://policies.google.com/privacy">Google Privacy Policy</a>. You can disconnect in Platforms or revoke access through ' + revoke + '.'],
    ['Screen, microphone and recordings', 'Android asks before screen capture. Your screen, notifications and enabled audio can be visible or audible to viewers. Live media goes to the streaming destination you select. Local recordings remain on your device unless you share them. Overlay access lets you control streaming above other apps.'],
    ['Talk Rooms and service providers', 'Other participants can see your profile and messages and hear shared voice. We use hosting and database providers to operate the service and LiveKit for supported voice sessions. Room messages and room details are stored on the server. Network providers may process IP addresses and request metadata.'],
    ['Retention and choices', 'Sessions expire after 30 days. Account details, rooms and chat may remain until you delete the account. YouTube credentials are removed on disconnect or account deletion. We use daily aggregate counters to manage API usage. We do not sell personal data. <a href="/delete-account">Delete your account</a> or contact us for access and corrections.']
  ]],
  terms: ['Effective 14 December 2026', 'Terms and conditions', [
    ['Using the service', 'By using UniqueStream you agree to these terms and to be bound by the ' + yt + '. UniqueStream is an independent application by Unique Apps. You must meet the age and eligibility requirements of the services you use.'],
    ['Your broadcasts', 'You retain rights to your content. Only stream material you have permission to share. Get consent before broadcasting someone else’s voice or private information. Follow YouTube community guidelines and copyright rules.'],
    ['Respect other people', 'Do not harass others, impersonate people, send spam, interfere with the service or bypass access and usage limits. We may restrict access for misuse.'],
    ['Availability and control', 'Connection quality, device restrictions and third-party API availability affect broadcasts and chat. Review visibility before going live. You may stop using the service and <a href="/delete-account">delete your account</a> at any time.'],
    ['Questions', 'Read our <a href="/privacy">privacy policy</a> or contact ' + contact + '.']
  ]],
  about: ['Unique Apps', 'About UniqueStream', [
    ['Made for Android creators', 'UniqueStream brings screen broadcasting, live chat, audio controls and local recording together on your Android device.'],
    ['Start here', 'Read the <a href="/help">streaming guide</a> or <a href="/contact">contact our team</a>.']
  ]]
};
const home = `<section class="hero"><div><small>ANDROID 10+ &nbsp; / &nbsp; LIVE STREAMING</small>
<h1>Go live.<br><em>Stay in play.</em></h1>
<p>Stream your Android screen to YouTube, mix your mic and follow live chat without leaving the game.</p>
<a class="button" href="/help">Start streaming &nbsp; ↗</a><a class="more" href="#features">Explore features ↓</a></div>
<div class="preview" role="img" aria-label="Illustration of a mountain game with a live chat overlay">
<img src="/assets/scene.svg" alt=""><b>● &nbsp;LIVE</b><span>00:12:46</span>
<div class="chat"><strong>Maya</strong> &nbsp; What a view!<br><strong>Arun</strong> &nbsp; Almost at the summit</div>
</div></section>
<section id="features"><small>CREATOR TOOLS</small><h2>One screen. Your whole setup.</h2><div class="grid">
<article><small>01 / VIDEO</small><h3>Screen capture</h3><p>Broadcast a game or walkthrough. Record a local take before you go live.</p></article>
<article><small>02 / AUDIO</small><h3>Voice and game audio</h3><p>Balance commentary with supported in-game sound. Bring friends into a Talk Room.</p></article>
<article><small>03 / OVERLAYS</small><h3>Live chat</h3><p>Follow YouTube messages and access stream controls from a floating overlay.</p></article></div></section>`;
function render(page) {
  const body = page ? `<section class="copy"><small>${page[0]}</small><h1>${page[1]}</h1>${page[2].map(([h,p]) => `<h2>${h}</h2><p>${p}</p>`).join('')}</section>` : home;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${page ? page[1] : 'Android screen streaming'} · UniqueStream</title><link rel="stylesheet" href="/assets/site.css"></head>
<body><header>${brand}<nav><a href="/#features">Features</a><a href="/help">Help</a><a href="/contact">Support</a></nav></header>
<main>${body}</main><footer><span>© 2026 Unique Apps</span><a href="/about">About</a><a href="/privacy">Privacy policy</a><a href="/terms">Terms</a><a href="/delete-account">Delete account</a><a href="/contact">Contact</a></footer></body></html>`;
}
module.exports = app => {
  app.use('/assets', express.static(path.join(__dirname, 'public')));
  for (const [slug, page] of Object.entries({ '': null, ...pages })) {
    app.get('/' + slug, (_, res) => res.set({
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
      'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff'
    }).send(render(page)));
  }
  app.get('/support', (_, res) => res.redirect('/contact'));
};
