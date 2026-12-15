'use strict';
const express = require('express');
const path = require('node:path');
const email = 'uniqueappsorg@gmail.com';
const contact = '<a href="mailto:' + email + '">' + email + '</a>';
const revoke = '<a href="https://myaccount.google.com/connections">Google Account connections</a>';
const yt = '<a href="https://www.youtube.com/t/terms">YouTube Terms of Service</a>';
const brand = '<a class="brand" href="/"><img src="/assets/mark.svg" alt="" width="42" height="42">UniqueStream</a>';
const pages = {
  help: ['Help centre', 'Your first stream', [
    ['01   Connect your channel', 'On the Welcome page, read the policies and select Agree and continue. Sign in with Google, tap Continue and review the required permissions. Then open Platforms, choose YouTube and grant access to the channel you want to use. Check that live streaming is enabled on that channel.'],
    ['02   Prepare a private test', 'Choose your title, visibility and audience. Select Private for your first test. Turn on Do Not Disturb and close apps that might show personal information.'],
    ['03   Check your audio', 'Allow microphone access for commentary. Some games and calls restrict audio capture. Make a short local recording and play it back with headphones.'],
    ['04   Start and stop', 'Start the stream and approve Android screen sharing. Use the floating controls to mute your mic or end the stream. Confirm the broadcast has ended in YouTube Studio.'],
    ['How do I use Game Voice Chat?', 'Open Settings → Game voice-chat compatibility, read the Mic Share explanation and tap Continue. In Android Accessibility settings, select UniqueStream Mic Share and enable it. Return to UniqueStream and test your microphone with a private stream. Some games and devices prevent microphone sharing.'],
    ['How do I turn it off?', 'Turn off Game voice-chat compatibility in UniqueStream Settings. To disable the service itself, open Android Settings → Accessibility → UniqueStream Mic Share and switch it off. Normal streaming does not require Accessibility.'],
    ['Need help signing in?', 'On the Welcome screen, select Agree and continue, then Sign in with Google. Choose a Google account and wait for your email to appear. Tap Continue to review permissions. After granting access, return to UniqueStream and tap Continue again to enter the app.', 'sign-in'],
    ['Google sign-in did not finish', 'Check your connection and update Google Play services. If you closed the account picker, tap Sign in with Google again. If you see an OAuth client ID error, <a href="/contact">contact support</a> with your Android version, app version and where you installed the app. Never send a password or sign-in code.'],
    ['Is YouTube sign-in separate?', 'Yes. Google sign-in creates your UniqueStream profile. To connect a channel, open Platforms and choose YouTube after setup.'],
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
  privacy: ['Effective 15 December 2026', 'Privacy policy', [
    ['Who runs UniqueStream?', 'Unique Apps provides this Android streaming app and its supporting services. Contact ' + contact + ' about privacy or your data.'],
    ['Accounts and sign-in', 'We use your Google identifier, profile name, email and photo to sign you in and display your profile. We store account details and session credentials on the server. Device preferences and credentials are also stored locally. Google passwords are not requested by UniqueStream.'],
    ['YouTube API Services', 'With your permission, UniqueStream uses YouTube API Services to access channel information, manage broadcasts, read and send chat, and display statistics. The server stores encrypted refresh tokens for connected channels. Google handles data under the <a href="https://policies.google.com/privacy">Google Privacy Policy</a>. You can disconnect in Platforms or revoke access through ' + revoke + '.'],
    ['Stream diagnostics and moderation', 'We record session times, resolution, frame rate, dropped frames, bitrate, account-linked session identifiers, reconnects, message counts, API request counts, errors and response times to manage quota and diagnose reliability. Reports exclude chat text, tokens and viewer names. Pending reports are retried for up to seven days. Session reports are removed after 30 days or on account deletion. Anonymous project quota totals are retained separately. When you confirm a moderation action, we send the relevant message or channel ID to YouTube to delete a message, restrict a user or change a moderator role.'],
    ['Screen, microphone and recordings', 'Android asks before screen capture. Your screen, notifications and enabled audio can be visible or audible to viewers. Live media goes to the streaming destination you select. Local recordings remain on your device unless you share them. Overlay access lets you control streaming above other apps.'],
    ['Optional Accessibility access for Game Voice Chat', 'When you enable UniqueStream Mic Share in Android Accessibility settings, the service disables window event subscriptions when connected and ignores any events it receives. Window content retrieval is disabled. We do not use Accessibility to read text, observe what you type, control other apps or collect, store or transmit accessibility event data.'],
    ['How Mic Share works', 'The service helps keep the microphone available during in-game voice chat and helps protect an already running broadcast or recording from background cleanup. It uses local connection and session status. It does not grant microphone access or start screen capture. Those permissions are separate. Microphone sound can be heard by viewers or participants when you share it.'],
    ['Your choice', 'You can decline Mic Share and still use normal streaming. Turn off Game voice-chat compatibility in the app and disable UniqueStream Mic Share in Android Settings → Accessibility to revoke access. See the <a href="/help">setup guide</a>.'],
    ['Talk Rooms and service providers', 'Other participants can see your profile and messages and hear shared voice. We use hosting and database providers to operate the service and LiveKit for supported voice sessions. Room messages and room details are stored on the server. Network providers may process IP addresses and request metadata.'],
    ['Retention and choices', 'Sessions expire after 30 days. Account details, rooms and chat may remain until you delete the account. YouTube credentials are removed on disconnect or account deletion. We use daily aggregate counters to manage API usage. We do not sell personal data. <a href="/delete-account">Delete your account</a> or contact us for access and corrections.']
  ]],
  terms: ['Effective 15 December 2026', 'Terms and conditions', [
    ['Chat moderation', 'Use moderation controls only where you have permission. YouTube applies these actions to your live chat. Removing a restriction does not restore deleted messages.'],
    ['Using the service', 'By using UniqueStream you agree to these terms and to be bound by the ' + yt + '. UniqueStream is an independent application by Unique Apps. You must meet the age and eligibility requirements of the services you use.'],
    ['Google sign-in and permissions', 'The Android app asks you to accept these terms and our <a href="/privacy">privacy policy</a>, then sign in with Google. YouTube channel access requires separate authorization. Keep your login credentials and stream keys private. You may revoke authorization in your Google account.'],
    ['Game Voice Chat and Accessibility', 'UniqueStream Mic Share is optional. Enable it only if you want help maintaining microphone capture while using in-game chat. Android, the game and device settings can still restrict simultaneous audio capture. Check your audio before broadcasting and get permission from everyone whose voice you share. You can disable Mic Share in Android Accessibility settings at any time.'],
    ['Software licences', 'Third-party software remains subject to its own terms. View our <a href="/licenses">licences and acknowledgements</a>.'],
    ['Your broadcasts', 'You retain rights to your content. Only stream material you have permission to share. Get consent before broadcasting someone else’s voice or private information. Follow YouTube community guidelines and copyright rules.'],
    ['Respect other people', 'Do not harass others, impersonate people, send spam, interfere with the service or bypass access and usage limits. We may restrict access for misuse.'],
    ['Availability and control', 'Connection quality, device restrictions and third-party API availability affect broadcasts and chat. Review visibility before going live. You may stop using the service and <a href="/delete-account">delete your account</a> at any time.'],
    ['Questions', 'Read our <a href="/privacy">privacy policy</a> or contact ' + contact + '.']
  ]],
  licenses: ['Unique Apps', 'Licences and acknowledgements', [
    ['UniqueStream and RootEncoder', 'UniqueStream incorporates RootEncoder by pedroSG94 and contributors. Read the <a href="/assets/licenses/notice.txt">project notice</a> and <a href="/assets/licenses/apache.txt">Apache License 2.0</a>.'],
    ['Audio processing', 'Read the licence notices for <a href="/assets/licenses/nnnoiseless.txt">nnnoiseless</a> and <a href="/assets/licenses/rustfft.txt">RustFFT</a>.'],
    ['Dependencies', 'See the <a href="/assets/licenses/android.txt">Android dependency list</a> and <a href="/assets/licenses/native.txt">native library notices</a>. These notices are also available offline in Settings → Open-source licences.']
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
<article><small>02 / AUDIO</small><h3>Voice and game audio</h3><p>Mix game audio with your mic. Try optional Mic Share for in-game voice chat or bring friends into a Talk Room.</p></article>
<article><small>03 / OVERLAYS</small><h3>Live chat</h3><p>Follow YouTube messages and access stream controls from a floating overlay.</p></article></div></section>`;
function render(page) {
  const body = page ? `<section class="copy"><small>${page[0]}</small><h1>${page[1]}</h1>${page[2].map(([h,p,id]) => `<h2${id ? ' id="' + id + '"' : ''}>${h}</h2><p>${p}</p>`).join('')}</section>` : home;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${page ? '' : '<meta name="google-site-verification" content="8GzYf6cSxKoolnzqqPfmDRSGWqZxuUIk_MtMSoKoX04" />'}
<title>${page ? page[1] : 'Android screen streaming'} · UniqueStream</title><link rel="stylesheet" href="/assets/site.css"></head>
<body><header>${brand}<nav><a href="/#features">Features</a><a href="/help">Help</a><a href="/contact">Support</a></nav></header>
<main>${body}</main><footer><span>© 2026 Unique Apps</span><a href="/about">About</a><a href="/privacy">Privacy policy</a><a href="/terms">Terms</a><a href="/licenses">Licences</a><a href="/delete-account">Delete account</a><a href="/contact">Contact</a></footer></body></html>`;
}
module.exports = app => {
  app.use('/assets', express.static(path.join(__dirname, 'public')));
  for (const [slug, page] of Object.entries({ '': null, ...pages })) {
    app.get('/' + slug, (_, res) => res.set({
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
      'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff'
    }).send(render(page)));
  }
  app.get('/licences', (_, res) => res.redirect('/licenses'));
  app.get('/support', (_, res) => res.redirect('/contact'));
};
