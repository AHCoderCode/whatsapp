import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const files = {
  app: read("app.js"),
  backend: read("backend.js"),
  featureGaps: read("feature-gaps.js"),
  groupCalls: read("group-calls.js"),
  groupTurn: read("supabase/functions/whatsapp-group-turn-credentials/index.ts"),
  cleanup: read("supabase/functions/whatsapp-expiry-cleanup/index.ts"),
  groupCallLimitMigration: read("supabase/migrations/20261031091826_whatsapp_group_call_participant_limit.sql"),
  blockScopeMigration: read("supabase/migrations/20261031092054_whatsapp_block_scope_direct_chats_only.sql"),
  blockInsertMigration: read("supabase/migrations/20261111195500_prevent_direct_message_insert_across_blocks.sql"),
  offlineDeliveryMigration: read("supabase/migrations/20261123083300_whatsapp_offline_cache_and_delivery_receipts.sql"),
  privacyPolicy: read("privacy-policy.html"),
  termsOfService: read("terms-of-service.html"),
  accountDeletion: read("account-deletion.html"),
  nativeNotifications: read("android-native/app/src/main/java/com/ahcodercode/whatsapp/NativeCallNotifications.java"),
  nativeReceiver: read("android-native/app/src/main/java/com/ahcodercode/whatsapp/CallNotificationActionReceiver.java"),
  nativeActivity: read("android-native/app/src/main/java/com/ahcodercode/whatsapp/MainActivity.java"),
  nativeMessaging: read("android-native/app/src/main/java/com/ahcodercode/whatsapp/WhatsAppMessagingService.java"),
  incomingActivity: read("android-native/app/src/main/java/com/ahcodercode/whatsapp/IncomingCallActivity.java"),
  updater: read("updater.js"),
  buildWorkflow: read(".github/workflows/build-native-android.yml"),
  nativeManifest: read("android-native/app/src/main/AndroidManifest.xml"),
  directManifest: read("android-native/app/src/direct/AndroidManifest.xml"),
  nativeGradle: read("android-native/app/build.gradle"),
  calls: read("calls.js"),
  sw: read("sw.js"),
  entryCss: read("entry.css"),
  html: read("index.html"),
  css: read("styles.css"),
  manifest: read("manifest.webmanifest"),
  push: read("supabase/functions/whatsapp-push/index.ts"),
  turn: read("supabase/functions/master-chat-turn-credentials/index.ts"),
  pushMigration: read("supabase/migrations/20261028123000_whatsapp_device_push_notifications.sql"),
  connectedCallMigration: read("supabase/migrations/20261101121857_add_aeroshell_call_connected_timestamp.sql"),
  deviceMigration: read("supabase/migrations/20261028130000_whatsapp_linked_devices.sql"),
  signalFallbackMigration: read("supabase/migrations/20261030081609_add_webrtc_direct_fallback_signal_kinds.sql"),
  signalFallbackRlsMigration: read("supabase/migrations/20261030081801_extend_webrtc_direct_fallback_signaling_rls.sql"),
  signalFallbackTriggerMigration: read("supabase/migrations/20261030082258_allow_authenticated_webrtc_fallback_signal_types.sql"),
  messageCapsMigration: read("supabase/migrations/20261211121206_whatsapp_remove_message_character_caps.sql")
};
let passed = 0;
let failed = 0;
function check(name, run) {
  try {
    run();
    passed++;
    console.log("PASS " + name);
  } catch (error) {
    failed++;
    console.error("FAIL " + name + ": " + (error?.message || error));
  }
}
function includes(source, value, message) {
  assert.ok(source.includes(value), message || "missing expected source: " + value);
}
function excludes(source, value, message) {
  assert.ok(!source.includes(value), message || "unexpected source found: " + value);
}

for (const [name, source] of [["app.js",files.app],["backend.js",files.backend],["feature-gaps.js",files.featureGaps],["group-calls.js",files.groupCalls],["calls.js",files.calls],["sw.js",files.sw],["updater.js",files.updater]]) {
  check(name + " JavaScript parses", () => new Script(source, { filename: name }));
}
check("group calling uses authenticated group-call rows and relay-only mesh peers", () => {
  for (const marker of ["aeroshell_group_calls","aeroshell_group_call_participants","aeroshell_group_call_signals","whatsapp-group-turn-credentials","iceTransportPolicy: \"relay\"","notify-group-call","wa-group-accept","wa-group-end"]) {
    includes(files.groupCalls, marker);
  }
  includes(files.groupTurn, "aeroshell_group_turn_credential_requests");
  includes(files.groupTurn, "METERED_TURN_DOMAIN");
  includes(files.groupCallLimitMigration, "enforce_group_call_participant_limit");
  includes(files.groupCallLimitMigration, "participant_count >= 8");
  includes(files.groupCallLimitMigration, "FOR UPDATE");
  includes(files.blockScopeMigration, "group_id IS NOT NULL");
  includes(files.cleanup, "staleGroupCallsEnded");
  includes(files.cleanup, "staleCallCutoff");
  includes(files.push, "async function notifyGroupCall");
  includes(files.push, 'body.action === "notify-group-call"');
});
check("media, privacy, subgroup and synced-list handlers are present", () => {
  for (const marker of ["wa-publish-status","wa-publish-channel-post","whatsapp_user_blocks","whatsapp_user_reports","whatsapp_disappearing_settings","whatsapp_custom_chat_lists","whatsapp_community_groups"]) {
    includes(files.featureGaps, marker);
  }
  includes(files.app, "WhatsAppFeatureGaps.onBackendData");
});
check("feature-gap module is in the app shell cache", () => {
  includes(files.html, "/feature-gaps.js?v=whatsapp-ui-20261216a");
  includes(files.sw, "/feature-gaps.js?v=whatsapp-ui-20261216a");
  includes(files.html, "/group-calls.js?v=whatsapp-ui-20261216a");
  includes(files.sw, "/group-calls.js?v=whatsapp-ui-20261216a");
});
check("inline HTML scripts parse", () => {
  const scripts = [...files.html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .map(match => match[1]).filter(source => source.trim());
  assert.ok(scripts.length >= 2);
  scripts.forEach((source, index) => new Script(source, { filename: "index-inline-" + index }));
});
check("manifest is valid JSON", () => JSON.parse(files.manifest));
check("CSS braces balance", () => assert.equal((files.css.match(/{/g)||[]).length, (files.css.match(/}/g)||[]).length));
check("archived conversations return to their source list and support native Back", () => {
  includes(files.app, 'let chatListReturnView = "chats";');
  includes(files.app, "waConversation: true");
  includes(files.app, 'window.addEventListener("popstate"');
  includes(files.app, "function returnToChatList()");
  includes(files.app, 'if(action==="back-to-list"){returnToChatList();return;}');
  includes(files.app, 'if(t.dataset.view){setView(t.dataset.view);return;}');
});
check("attachment sends reconcile uncertain message inserts before deleting storage objects", () => {
  includes(files.backend, "async function insertStoredAttachmentMessage(row)");
  includes(files.backend, "WA_ATTACHMENT_STATE_UNKNOWN");
  includes(files.backend, '.eq("attachment_path",row.attachment_path).maybeSingle()');
  includes(files.backend, "attempt<3");
  includes(files.backend, "ascending:false}).limit(800)");
  includes(files.backend, 'if(error.code!==WA_ATTACHMENT_STATE_UNKNOWN)');
});
check("mobile app respects system safe areas and accessible reduced-motion preferences", () => {
  includes(files.css, ".app-screen{padding-top:env(safe-area-inset-top,0px)}");
  includes(files.css, "min-width:40px;min-height:40px");
  includes(files.css, "@media(prefers-reduced-motion:reduce)");
});
check("calls recover after prolonged disconnects and tolerate realtime signaling gaps", () => {
  includes(files.calls, '},60000);');
  includes(files.calls, "const CALL_RECONNECT_GRACE_MS=45000;");
  includes(files.calls, "The call connection could not recover.");
  includes(files.calls, "function startCallSignalPolling(callId)");
  includes(files.calls, 'startCallSignalPolling(call.id);');
  includes(files.calls, '.eq("call_id",expectedId).eq("to_user_id",current.id)');
  includes(files.calls, 'const transition=call&&!String(call.id).startsWith("pending-")');
  includes(files.backend, '.limit(500)');
});
check("conversation refreshes preserve the live composer and message scroll", () => {
  includes(files.app, "function isComposerEngaged()");
  includes(files.app, "function refreshVisibleConversationMessages()");
  includes(files.app, "const composerHasDraft=!!(composerInput&&String(composerInput.value||\"\").trim());");
  includes(files.app, "const preserveComposer = !!oldInput");
  includes(files.backend, "refreshVisibleConversationMessages()");
  includes(files.app, 'requestAnimationFrame(()=>{const input=$("#message-input");if(input&&!window.matchMedia("(max-width:700px)").matches)input.focus({preventScroll:true});});');
});
check("message sending has a direct button handler and duplicate-send protection", () => {
  includes(files.backend, 'event.target.closest("#message-form .send-button")');
  includes(files.backend, "const sendingMessageChats=new Set();");
  includes(files.backend, "sendingMessageChats.add(chatKey);");
  includes(files.backend, "sendingMessageChats.delete(chatKey);");
});
check("Settings expose only implemented controls and give Account logout an action", () => {
  includes(files.app, 'if(title==="Log out"){handleAction("logout",{});return;}');
  excludes(files.app, '"Media auto-download"');
  excludes(files.app, '"Keep chats archived"');
  excludes(files.app, '"Reaction notifications"');
  excludes(files.app, '"Security notifications"');
  includes(files.app, "These choices are saved on this device only.");
  includes(files.app, 'data-setting-value=\'"+esc(value)+"\'');
});
check("Archived screens return to Chats and settings navigation is simplified", () => {
  includes(files.app, 'const backAction=title==="Archived"||title==="Locked chats"?"back-to-chats":"back-to-list";');
  includes(files.app, 'if(action==="back-to-chats"){setView("chats");return;}');
  includes(files.app, "id='settings-category-select'");
  excludes(files.app, 'data-setting-tab=\'profile\'');
  excludes(files.app, '["image","Wallpaper","Set the chat wallpaper.","Default"]');
});
check("current asset version is shared by HTML and service worker", () => {
  includes(files.html, "whatsapp-ui-20261216a");
  includes(files.sw, "whatsapp-ui-20261216a");
  includes(files.manifest, "whatsapp-ui-20261216a");
  includes(files.sw, "whatsapp-ui-shell-v91");
});
check("message delete and edit update the visible conversation before the server round-trip", () => {
  includes(files.backend, 'const DELETED_MESSAGE_BODY="wa-deleted:v1"');
  includes(files.backend, "function removeLocalMessages(messageIds)");
  includes(files.backend, "function restoreMessageSnapshots(snapshots)");
  includes(files.backend, "async function hideMessagesForMe(messageIds)");
  includes(files.backend, "body:DELETED_MESSAGE_BODY");
  includes(files.backend, "message.text=body;");
  includes(files.backend, "bridge.renderMain()");
  includes(files.app, "This message was deleted");
  includes(files.app, "const pending=window.waAppBridge.editBackendMessage(ref.id,updated)");
  includes(files.app, "hideBackendMessages(ids)");
  includes(files.app, "if(!message||message.deleted)return;");
});
check("launch uses redesigned conversation-card startup and five mobile tabs", () => {
  includes(files.html, '<body class="wa-booting">');
  excludes(files.html, '<body class="wa-booting wa-entry-gated">');
  includes(files.html, "window.__waBootStartedAt=performance.now()");
  includes(files.html, "boot-thread-card");
  includes(files.html, "boot-wave");
  excludes(files.html, "boot-orbit-ring");
  includes(files.backend, "Math.max(0,900-elapsed)");
  includes(files.html, 'data-action="settings"');
  includes(files.css, "grid-template-columns:repeat(5,minmax(0,1fr))");
});
check("main pane animates only when navigating to another screen or chat", () => {
  includes(files.app, "let lastMainViewSignature =");
  includes(files.app, "wa-screen-enter");
  includes(files.css, "@keyframes wa-screen-enter");
  includes(files.css, "transition:transform .28s cubic-bezier(.2,.8,.2,1)");
});
check("message and channel-post text has no arbitrary 2,000-character cap", () => {
  excludes(files.app, "maxlength='2000'");
  excludes(files.app, "body.length>2000");
  excludes(files.app, "2,000 characters");
  excludes(files.backend, "body.length>2000");
  excludes(files.backend, "2,000 characters");
  excludes(files.backend, "maxlength='2000'");
  excludes(files.featureGaps, "maxlength='2000'");
  excludes(files.featureGaps, "slice(0, 2000)");
  includes(files.messageCapsMigration, "aeroshell_messages_body_check");
  includes(files.messageCapsMigration, "whatsapp_channel_posts_body_check");
  excludes(files.messageCapsMigration, "char_length(btrim(body)) <= 2000");
});
check("pointer focus has no blue outline while keyboard focus remains accessible", () => {
  includes(files.css, ":where(button,a,input,textarea,select):focus:not(:focus-visible)");
  includes(files.css, ":where(button,a):focus-visible{outline:2px solid #00a884");
  excludes(files.css, "#75b9ff");
  excludes(files.css, "#69a9ff");
});
check("mobile settings use a full-width account detail pane", () => {
  includes(files.css, ".settings-layout{display:flex!important;flex-direction:column!important");
  includes(files.css, ".setting-option-copy{flex:1 1 0;min-width:0");
});
check("contact profile uses consistent, semantic More options buttons", () => {
  includes(files.app, "wa-contact-options-card");
  includes(files.app, "wa-contact-option-row");
  for (const action of ["toggle-favorite","toggle-mute","disappearing","report-chat","block-chat","clear-chat","remove-contact"]) {
    includes(files.app, action);
  }
  includes(files.app, "More options");
});
check("contact info is full-width and independently scrollable on mobile", () => {
  includes(files.css, ".main-pane>.details-layout{display:flex!important;flex:1 1 auto!important");
  includes(files.css, ".details-content{display:block;flex:1 1 auto;width:100%;max-width:100%;min-width:0");
  includes(files.css, "grid-template-columns:22px minmax(0,1fr) 16px");
  includes(files.css, ".wa-contact-option-copy strong{display:block;min-width:0;max-width:100%");
  includes(files.css, "overflow-y:auto;overscroll-behavior:contain");
});
check("contact details copy and edit controls have separate tap targets", () => {
  includes(files.app, "wa-contact-detail-row");
  includes(files.app, "wa-contact-inline-action");
  includes(files.app, "copy-chat-username");
  includes(files.app, "copy-chat-phone");
});
check("Calls history has dedicated responsive rows", () => {
  includes(files.app, "wa-call-history-row");
  includes(files.app, "wa-call-history-direction");
  includes(files.css, ".wa-call-history-list{");
});
check("call setup overlaps push, TURN and microphone waits without disabling relay-only ICE", () => {
  includes(files.calls, 'iceTransportPolicy:"relay",iceCandidatePoolSize:1');
  includes(files.calls, 'action:"notify-call",callId:newId');
  includes(files.calls, "const relaySetup=relayServers(call.id).then");
  includes(files.calls, "startCallPushReminders(newId,client)");
});
check("Android incoming-call actions launch the Activity directly and can wake the lock screen", () => {
  includes(files.nativeManifest, "android.permission.USE_FULL_SCREEN_INTENT");
  includes(files.nativeNotifications, "builder.setFullScreenIntent(");
  includes(files.nativeReceiver, "PendingIntent.getActivity(");
  excludes(files.nativeReceiver, "return PendingIntent.getBroadcast(");
  includes(files.nativeActivity, "setShowWhenLocked(incomingCall)");
  includes(files.nativeActivity, "setTurnScreenOn(incomingCall)");
  includes(files.nativeActivity, "canUseFullScreenIntent()");
});
check("dedicated incoming-call activity presents Accept and Decline above the lock screen", () => {
  includes(files.nativeManifest, 'android:name=".IncomingCallActivity"');
  includes(files.incomingActivity, "setShowWhenLocked(true)");
  includes(files.incomingActivity, "setTurnScreenOn(true)");
  includes(files.incomingActivity, 'accept.setText("Accept")');
  includes(files.incomingActivity, 'decline.setText("Decline")');
});
check("web/PWA clients receive an actionable update banner while Android checks signed APK releases", () => {
  includes(files.updater, "WhatsApp update available");
  includes(files.updater, 'data-wa-web-update-reload');
  includes(files.updater, "controllerchange");
  includes(files.updater, "registration.update()");
  includes(files.updater, "native.checkForUpdates()");
  includes(files.updater, "downloadAndInstallUpdate(latestUpdate.apkUrl, latestUpdate.sha256)");
  includes(files.updater, "waNativeUpdateGetState");
  includes(files.updater, "waNativeUpdateCheckNow");
  includes(files.updater, "waNativeUpdateInstall");
  includes(files.updater, "data-wa-native-update-check");
  includes(files.updater, "data-wa-native-update-install");
  includes(files.updater, "notifyUpdateState");
  includes(files.updater, "if (installing) {\n      installing = false;");
});

check("every Android Update tap refreshes and installs only the newest published APK", () => {
  includes(files.updater, 'const APP_BUILD = "whatsapp-ui-20261216a"');
  includes(files.updater, "installAfterFreshCheck = true");
  includes(files.updater, "repeatFreshCheckAfterCurrent = true");
  includes(files.updater, "check(true)");
  includes(files.updater, "beginInstallOfLatestRelease()");
  includes(files.updater, "Could not verify the newest release. Nothing was installed.");
  includes(files.nativeActivity, '/releases?per_page=100');
  includes(files.nativeActivity, "newestPublishedRelease(releases)");
  includes(files.nativeActivity, "if (versionCode > newestVersionCode)");
  includes(files.nativeActivity, "No older release was installed.");
});
check("PWA app shell and service worker share the current update build", () => {
  includes(files.html, "whatsapp-ui-20261216a");
  includes(files.sw, "whatsapp-ui-20261216a");
  includes(files.manifest, "whatsapp-ui-20261216a");
  includes(files.sw, "whatsapp-ui-shell-v91");
});
check("Android update remains available from Settings after dismissing the banner", () => {
  includes(files.app, '["updates","download","App updates"]');
  includes(files.app, "waNativeUpdateGetState");
  includes(files.app, "wa-native-update-state");
  includes(files.app, "wa-update-panel");
  includes(files.app, "Download and install");
});
check("in-app update checker validates trusted release APK and checksum before install", () => {
  includes(files.updater, "Update now");
  includes(files.nativeActivity, "downloadAndInstallUpdate(String url, String sha256)");
  includes(files.nativeActivity, "MessageDigest.getInstance");
  includes(files.nativeActivity, "hasSameSigningCertificate(apk)");
  includes(files.buildWorkflow, "ANDROID_SIGNING_KEYSTORE_BASE64");
  includes(files.buildWorkflow, "softprops/action-gh-release@v2");
  includes(files.buildWorkflow, "APK SHA-256:");
});
check("WebView attachment inputs remain clickable and native calls set audio mode", () => {
  includes(files.app, 'addInput.style.cssText="position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none;z-index:-1');
  includes(files.calls, "beginNativeCallAudioSession();");
  includes(files.calls, "endNativeCallAudioSession();");
  includes(files.calls, "beginCallAudio(speakerOn)");
  includes(files.nativeActivity, "AudioManager.MODE_IN_COMMUNICATION");
  includes(files.nativeActivity, "AudioManager.STREAM_VOICE_CALL");
  includes(files.nativeActivity, "getStreamMaxVolume(AudioManager.STREAM_VOICE_CALL)");
  includes(files.nativeActivity, "Math.round(maximum * 0.68f)");
  includes(files.nativeActivity, "restoreNativeCallVolume(manager)");
  includes(files.nativeActivity, "setCommunicationDevice(device)");
  includes(files.nativeActivity, "TYPE_BUILTIN_EARPIECE");
  excludes(files.nativeActivity, "TYPE_BUILTIN_SPEAKER) && manager.setCommunicationDevice(device)");
});
check("call speaker starts in earpiece mode and uses separate speaker/earpiece output levels", () => {
  includes(files.calls, "speakerOn=false");
  includes(files.calls, "speakerOn=false");
  includes(files.calls, "element.volume=speakerOn?0.86:0.68");
  excludes(files.calls, "createMediaStreamSource(stream)");
  excludes(files.calls, "gain.gain.value=speakerOn?2.6:0.82");
  includes(files.nativeActivity, "TYPE_BUILTIN_EARPIECE");
  includes(files.nativeActivity, "setStreamVolume(AudioManager.STREAM_VOICE_CALL");
});
check("minimized calls stay connected while chats remain accessible", () => {
  includes(files.calls, "callMinimized=false");
  includes(files.calls, "data-wa-call='minimize'");
  includes(files.calls, "data-wa-call='restore'");
  includes(files.calls, "class='wa-call-mini'");
  includes(files.calls, "class='wa-call-persistent-audio'");
  includes(files.calls, "if(callMinimized&&!incoming)");
  includes(files.css, ".wa-call-mini{");
  includes(files.calls, "else if(callAction===\"minimize\")minimizeCall()");
  includes(files.calls, "else if(callAction===\"restore\")restoreCall()");
});
check("speaker route changes both Android output route and call output gain", () => {
  includes(files.calls, "setNativeCallSpeaker(speakerOn)");
  includes(files.calls, "element.volume=speakerOn?0.86:0.68");
  excludes(files.calls, "callOutputAudioContext");
  includes(files.nativeActivity, "adjustNativeCallVolume(manager, enabled)");
  includes(files.calls, "function updateCallOutputGain()");
  includes(files.calls, 'button.innerHTML=bridge.icon("volume")+"<span>Speaker</span>"');
  excludes(files.calls, "Speaker on");
  includes(files.nativeActivity, "TYPE_BUILTIN_EARPIECE");
  includes(files.nativeActivity, "MODE_IN_COMMUNICATION");
});
check("mute disables every active local WebRTC microphone sender", () => {
  includes(files.calls, "function applyMuteState()");
  includes(files.calls, 'sender.track.kind==="audio"');
  includes(files.calls, "tracks.forEach(track=>{track.enabled=!muted;})");
});

check("audio call screen centers the contact name, profile photo and live status", () => {
  includes(files.calls, 'function callAvatarMarkup(peer,className="wa-call-avatar")');
  includes(files.calls, "<div class='wa-call-audio-stage'><h2>");
  includes(files.calls, "callAvatarMarkup(peer)");
  includes(files.calls, "wa-call-status-indicator");
  includes(files.calls, "wa-call-status-text");
  includes(files.css, ".wa-call-audio-stage .wa-call-avatar");
  includes(files.css, "background:#202124!important");
});
check("speaker and mute use a slightly lighter charcoal inactive state and white enabled state", () => {
  includes(files.calls, 'button.classList.toggle("active",muted)');
  includes(files.calls, 'button.classList.toggle("active",speakerOn)');
  includes(files.css, '.wa-call-control[data-wa-call="mute"]:not(.active)');
  includes(files.css, '.wa-call-control[data-wa-call="speaker"].active');
  includes(files.css, 'background:#36383b!important');
  includes(files.css, 'background:#fff!important');
  includes(files.css, '.wa-call-control.active:not([data-wa-call="mute"]):not([data-wa-call="speaker"])');
});

check("optional four-digit app lock is stored locally with a salted PBKDF2 verifier", () => {
  includes(files.app, "const APP_PIN_ITERATIONS=210000");
  includes(files.app, 'name:"PBKDF2"');
  includes(files.app, 'hash:"SHA-256"');
  includes(files.app, "window.crypto.subtle.deriveBits");
  includes(files.app, "window.crypto.getRandomValues(saltBytes)");
  includes(files.app, "wa_device_app_pin_v1_");
  includes(files.app, "localStorage.setItem(appPinStorageKey(),JSON.stringify(config))");
  includes(files.app, "verifyAppPinCode(current,config)");
  excludes(files.app, "localStorage.setItem(appPinStorageKey(),pin)");
});
check("app PIN lock blocks app UI on launch and when the app returns from background", () => {
  includes(files.app, "function showAppPinLock()");
  includes(files.app, "function lockAppForBackground()");
  includes(files.app, 'document.addEventListener("visibilitychange"');
  includes(files.app, 'window.addEventListener("pagehide",lockAppForBackground)');
  includes(files.app, "if(hasAppPinConfigured(currentUser.username))showAppPinLock()");
  includes(files.app, "element.inert=!!locked");
  includes(files.app, "failures>=5?Date.now()+30000:0");
});
check("App lock settings allow PIN setup, change and removal with a four-digit check", () => {
  includes(files.app, 'if(title==="App lock"){openAppLockDialog();return;}');
  includes(files.app, 'data-dialog-action=\'enable-app-pin\'');
  includes(files.app, 'data-dialog-action=\'change-app-pin\'');
  includes(files.app, 'data-dialog-action=\'disable-app-pin\'');
  includes(files.app, "Enter exactly four digits for the PIN.");
  includes(files.app, "The current PIN is incorrect.");
  includes(files.app, "Require a four-digit PIN when WhatsApp opens or returns to the foreground.");
  includes(files.css, ".wa-app-pin-lock{");
  includes(files.css, ".wa-app-pin-submit{");
});
check("missed and connected call events are synced as WhatsApp-style chat cards", () => {
  includes(files.calls, "CALL_MESSAGE_PREFIX+JSON.stringify(event)");
  includes(files.calls, 'const outcome=outcomeOverride==="declined"?"declined":connected?"completed":"missed";');
  includes(files.calls, "function markCallConnectedOnServer(callId)");
  includes(files.calls, 'action:"mark-call-connected"');
  includes(files.calls, "transitionBody.connectedAt=connectedAtForEnd");
  includes(files.push, "async function markCallConnected(userId: string, body: any, authorization: string)");
  includes(files.push, "async function persistDirectCallHistory(userClient: any, userId: string, call: any)");
  includes(files.push, 'body.action === "mark-call-connected"');
  includes(files.connectedCallMigration, "ADD COLUMN IF NOT EXISTS connected_at timestamptz");
  includes(files.backend, "CALL_MESSAGE_PREFIX");
  includes(files.backend, "callEvent");
  includes(files.backend, "participants.includes(String(chat.id))");
  includes(files.app, "wa-call-event-card");
  includes(files.app, "call-event-message");
  includes(files.css, ".wa-call-event-card.missed{background:#d93645");
  includes(files.css, ".wa-call-event-card.completed{background:#128c7e");
  includes(files.app, "Missed outgoing ");
  includes(files.app, "Missed incoming ");
});
check("declining an incoming call creates an explicit declined event for the caller", () => {
  includes(files.calls, "async function persistCallEvent(call,client,current,outcomeOverride,connectedAtOverride)");
  includes(files.calls, 'nextStatus==="rejected"?"declined":undefined');
  includes(files.push, 'outcome: call.status === "rejected" ? "declined"');
  includes(files.push, 'prior.outcome === "missed" && event.outcome !== "missed"');
  includes(files.push, 'The other person declined your call.');
  includes(files.backend, '["missed","completed","declined"].includes(value.outcome)');
  includes(files.backend, 'Your "+callKind+" call was declined');
  includes(files.backend, 'You declined the "+callKind+" call');
  includes(files.app, 'const declinedCall=!!callEvent&&callEvent.outcome==="declined";');
  includes(files.css, ".wa-call-event-card.declined{");
});
check("attachment menu opens the Android file picker before closing and has a WebView fallback", () => {
  const start = files.app.indexOf("function runMenuAction");
  const end = files.app.indexOf('document.addEventListener("click",event=>', start);
  const source = files.app.slice(start, end);
  const pickerBranch = source.indexOf('if(["pick-file","pick-image","pick-audio","camera"].includes(action))');
  const firstClose = source.indexOf("closePopup();");
  assert.ok(start >= 0 && end > start, "runMenuAction function must exist");
  assert.ok(pickerBranch >= 0 && pickerBranch < firstClose, "launch the file chooser before detaching the clicked menu item");
  includes(files.app, "function openAttachmentPicker(kind)");
  includes(files.app, 'typeof input.showPicker==="function"');
  includes(files.app, "else input.click()");
  includes(files.app, 'if(action==="pick-image"){openAttachmentPicker("image");return;}');
  includes(files.app, 'if(action==="pick-audio"){openAttachmentPicker("audio");return;}');
  includes(files.nativeActivity, "onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params)");
  includes(files.nativeActivity, "WebChromeClient.FileChooserParams.parseResult(result, data)");
});
check("microphone retries keep echo cancellation and noise processing enabled", () => {
  includes(files.calls, "CALL_MICROPHONE_CONSTRAINTS={echoCancellation:{ideal:true},noiseSuppression:{ideal:true},autoGainControl:{ideal:true}}");
  includes(files.calls, "audio:CALL_MICROPHONE_CONSTRAINTS");
  excludes(files.calls, "getUserMedia({audio:true,video:");
  includes(files.calls, "Could not start the microphone audio source.");
  includes(files.calls, "Allow the permission for WhatsApp in browser or Android app settings");
});
check("notification toggles roll back when background push registration fails", () => {
  includes(files.app, "The device subscription was not confirmed by the server.");
  includes(files.app, "state.settings[settingKey]=false;state.settings.notificationsSetupComplete=false;saveState();renderSettings();");
  includes(files.app, "Could not enable \"+labelForNotificationKey(settingKey)+\" notifications: \"+detail");
});
check("hidden call pages show a fallback if Web Push is delayed", () => {
  includes(files.calls, 'const tag="wa-call-"+String(call.id);');
  includes(files.calls, "registration.getNotifications({tag})");
  includes(files.calls, "renotify:false");
  excludes(files.calls, 'if(await registration.pushManager.getSubscription())return;');
});
check("legacy ESC compatibility aliases exist as browser globals", () => {
  includes(files.html, "var ESC = window.ESC = window.ESC || function");
  includes(files.html, "var Escape = window.Escape = window.Escape || ESC");
  includes(files.html, "var icon = window.icon = window.icon || function");
  includes(files.app, "window.ESC = window.ESC || esc");
});
check("checkmark icons use outlined strokes and blue read-state styling", () => {
  includes(files.html, 'id="i-checks" viewBox="0 0 24 24"><path');
  includes(files.html, 'fill="none" stroke="currentColor"');
  includes(files.app, 'const tickIcon=isQueued?"clock":isFailed?"x":isDelivered?"checks":"check"');
  includes(files.app, 'const tickClass=isQueued?"is-queued":isFailed?"is-failed":isRead?"is-read":isDelivered?"is-delivered":"is-sent"');
  includes(files.css, ".message-meta .message-read-status svg{fill:none!important;stroke:currentColor!important");
  includes(files.css, ".message-meta .message-read-status.is-read svg{color:#078ee8!important}");
});
check("startup notification onboarding registers all device push preferences", () => {
  includes(files.app, "async function promptNotificationSetup()");
  includes(files.app, "async function enableNotificationsFromPrompt()");
  includes(files.app, "messageNotifications:true,groupNotifications:true,callNotifications:true");
  includes(files.app, 'if(action==="enable-notifications"){void enableNotificationsFromPrompt();return;}');
  includes(files.backend, "promptNotificationSetup();},650)");
  includes(files.backend, "async function enableDevicePush(");
});
check("foreground notifications still show when another chat is open", () => {
  includes(files.backend, 'const appIsFocused=document.visibilityState==="visible"&&document.hasFocus();');
  includes(files.backend, 'if(!appIsFocused&&"serviceWorker" in navigator&&"PushManager" in window)');
});
check("online/offline presence is tracked and reflected in direct chats", () => {
  includes(files.backend, "function subscribePresence(userId)");
  includes(files.backend, '.on("presence",{event:"sync"},reconcile)');
  includes(files.backend, 'channel.track({user_id:String(userId),online:true');
  includes(files.app, 'chat.online ? "online" : "offline"');
});
check("call setup has bounded permission/relay/signaling waits", () => {
  includes(files.calls, "async function userMediaWithTimeout(video,ms=20000)");
  includes(files.calls, "function withCallTimeout(promise,ms,message)");
  includes(files.calls, 'renderCallOverlay("Calling…")');
  includes(files.calls, 'withCallTimeout(relayServers(newId),12000');
  includes(files.calls, "callSetupTimer=setTimeout(");
});
check("direct ICE fallback recovers a pending relay offer and retries several STUN routes", () => {
  includes(files.calls, 'connection.setLocalDescription({type:"rollback"})');
  includes(files.calls, "waitForSignalingStableForFallback");
  includes(files.calls, 'stun:stun.cloudflare.com:3478');
  includes(files.calls, 'stun:stun.l.google.com:19302');
  includes(files.calls, "direct ICE-restart offer");
  includes(files.calls, "network address may be visible");
  includes(files.calls, "pc&&!directFallbackLocalStarted");
});
check("failed TURN calls coordinate an encrypted direct ICE fallback", () => {
  includes(files.calls, 'const DIRECT_FALLBACK_ICE_SERVERS=[{urls:"stun:stun.relay.metered.ca:80"},{urls:"stun:stun.cloudflare.com:3478"}');
  includes(files.calls, "function configureDirectFallback(connection)");
  includes(files.calls, "connection.getConfiguration()");
  includes(files.calls, "iceServers:DIRECT_FALLBACK_ICE_SERVERS");
  includes(files.calls, "iceTransportPolicy:\"all\"");
  includes(files.calls, "configureDirectFallback(connection)");
  excludes(files.calls, "iceCandidatePoolSize:0");
  includes(files.calls, "connection.restartIce()");
  includes(files.calls, '"fallback-request"');
  includes(files.calls, '"fallback-offer"');
  includes(files.calls, '"fallback-answer"');
  includes(files.calls, '"fallback-ice"');
  includes(files.calls, "network address may be visible");
  excludes(files.calls, "No direct-connection fallback was attempted.");
  for (const kind of ["fallback-request", "fallback-offer", "fallback-answer", "fallback-ice"]) {
    includes(files.signalFallbackMigration, "'" + kind + "'::text");
    includes(files.signalFallbackRlsMigration, "kind = '" + kind + "'");
    includes(files.signalFallbackTriggerMigration, "new.kind = '" + kind + "'");
  }
  includes(files.signalFallbackRlsMigration, 'to authenticated');
  includes(files.signalFallbackRlsMigration, "private.aeroshell_chat_actor_is_valid()");
  includes(files.signalFallbackTriggerMigration, "security definer");
  includes(files.signalFallbackTriggerMigration, "auth.uid()");
  includes(files.signalFallbackTriggerMigration, "recent_signals >= 200");
});
check("optional feed failures cannot hide direct chats", () => {
  includes(files.backend, "if(profileResult.error)throw profileResult.error;");
  includes(files.backend, 'console.warn("Optional WhatsApp data could not load ("+label+"):"');
  includes(files.backend, "const relations=requestResult.error?[]:(requestResult.data||[]);");
  includes(files.backend, "const directMessagePeers=");
});
check("voice recorder exposes discard/send, upload retry, and live audio levels", () => {
  includes(files.backend, "data-wa-recording-action='cancel'");
  includes(files.backend, "data-wa-recording-action='send'");
  includes(files.backend, "data-wa-recording-action='retry'");
  includes(files.backend, "pendingVoiceSend={blob,options:");
  includes(files.backend, "async function sendPendingVoiceMessage()");
  includes(files.backend, "chatId:stoppedChatId");
  includes(files.backend, "createMediaStreamSource(recorderStream).connect(recorderAnalyser)");
  includes(files.backend, 'if(stopReason==="cancel"){say("Voice message discarded.");return;}');
  includes(files.css, ".wa-recording-bar{");
  includes(files.css, ".wa-recording-waveform i.active");
  includes(files.css, ".wa-voice-send-status{");
});
check("message selection uses querySelectorAll for a list of message rows", () => {
  assert.ok(files.app.includes('$$(".message-row",main).forEach('), "message row selection must use querySelectorAll");
  const withoutArraySelector=files.app.replace('$$(".message-row",main).forEach(', "");
  assert.ok(!withoutArraySelector.includes('$(".message-row",main).forEach('), "single-element querySelector must not be used with forEach");
});
check("incoming read receipts update visible blue ticks immediately", () => {
  includes(files.backend, 'table:"aeroshell_message_reads"},event=>{');
  includes(files.backend, 'if(message)message.status="read"');
  includes(files.app, 'outgoingIsRead?" is-read":outgoingIsDelivered?" is-delivered":outgoingIsQueued?" is-queued":outgoingIsFailed?" is-failed":""');
  includes(files.css, ".preview-check.is-read{color:#53bdeb}");
  includes(files.css, ".preview-check{width:17px;height:17px;flex:0 0 17px;color:#8696a0}");
});
check("read receipts require a visible focused conversation and re-check before writing", () => {
  includes(files.app, 'document.visibilityState!=="visible"||!document.hasFocus()');
  includes(files.app, 'return isOnScreen(main)&&isOnScreen($("#message-scroll",main));');
  includes(files.backend, "const stillVisible=()=>typeof bridge.isConversationVisible");
  includes(files.backend, "await new Promise(resolve=>requestAnimationFrame");
});
check("read receipts require the matching conversation to be visible", () => {
  includes(files.app, "isConversationVisible:");
  includes(files.backend, "bridge.isConversationVisible(chat.id)");
  includes(files.backend, "Only mark read when the matching conversation is actually visible");
});
check("multiple messages can be selected and forwarded together", () => {
  includes(files.app, "let selectedMessages = [];");
  includes(files.app, "selectedMessages.push(selectedMessageData(message,chat))");
  includes(files.app, "Forward messages");
});
check("Android share-in routes shared files into the multi-contact chooser", () => {
  includes(files.nativeManifest, 'android.intent.action.SEND_MULTIPLE');
  includes(files.nativeManifest, 'android.intent.action.SEND');
  includes(files.nativeActivity, "captureIncomingShare(intent)");
  includes(files.nativeActivity, "getIncomingShareFileBase64");
  includes(files.nativeActivity, "dispatchIncomingShare()");
  includes(files.app, "window.onWhatsAppNativeShare=function(payload)");
  includes(files.app, "data-incoming-share-contact");
  includes(files.backend, "shareIncomingContent");
});
check("signup requires Privacy Policy acknowledgement and Terms acceptance", () => {
  includes(files.app, "id='signup-terms'");
  includes(files.backend, 'if(!$("#signup-terms")?.checked)');
  includes(files.backend, "terms_accepted_at:termsAcceptedAt");
  includes(files.privacyPolicy, "not currently end-to-end encrypted");
  includes(files.termsOfService, "Terms of Service");
  includes(files.accountDeletion, "Account deletion is not available yet");
});
check("database rejects new direct messages across block relationships", () => {
  includes(files.blockInsertMigration, "AS RESTRICTIVE FOR INSERT");
  includes(files.blockInsertMigration, "whatsapp_user_blocks");
});
check("call history exposes received/sent filter and missed-call metadata", () => {
  includes(files.app, 'data-filter-id=\'received\'');
  includes(files.app, 'data-filter-id=\'sent\'');
  includes(files.backend, "durationSeconds:Math.max(0,Math.min(86400,Number(event&&event.durationSeconds)||0))");
  includes(files.app, 'row.outcome === "missed"');
});
check("block and report actions use Supabase safety records", () => {
  includes(files.backend, 'from("whatsapp_user_blocks")');
  includes(files.backend, 'from("whatsapp_user_reports")');
  includes(files.app, "submit-contact-report");
  includes(files.app, "confirm-block-chat");
});
check("settings startup uses querySelectorAll for its forEach loop", () => {
  const line = files.app.split(String.fromCharCode(10)).find(line => line.includes("#app-screen input,#app-screen textarea,[contenteditable='true']"));
  assert.ok(line, "applySettings field selector is present");
  assert.ok(line.trimStart().startsWith(String.fromCharCode(36).repeat(2)+"("), "field loop must use the querySelectorAll helper");
  assert.ok(!line.trimStart().startsWith(String.fromCharCode(36)+"("), "single-element querySelector must not be used with forEach");
});
check("Linked devices uses the backend bridge icon helper", () => {
  const line = files.backend.split(String.fromCharCode(10)).find(line => line.includes('icon("monitor")'));
  assert.ok(line && line.includes('bridge.icon("monitor")'), "Linked devices must call bridge.icon");
  assert.ok(!line || !line.includes('+icon("monitor")'), "undefined icon() call must not remain");
});
check("profile photo and About have independent editing actions", () => {
  includes(files.app, "data-action='change-profile-photo'");
  includes(files.app, "function editAboutDialog()");
  includes(files.app, "data-action='edit-about'");
  includes(files.backend, 'dialogAction==="save-about"');
});
check("new accounts can start a chat from the empty state", () => {
  includes(files.app, "wa-empty-actions");
  includes(files.app, "data-action='new-chat'>Find people");
  includes(files.app, "data-action='new-group'>Create group");
});
check("old recursive shared menu branch is absent", () => excludes(files.app, 'if(action==="broadcast-list"||action==="linked-devices"||action==="mark-all-read"'));
check("menu actions route to concrete handlers", () => {
  includes(files.app, '["linked-devices","mark-all-read","install-app"');
  includes(files.app, 'if(action==="linked-devices"){');
});
check("touch tap highlight and long-press text selection are suppressed", () => {
  includes(files.css, "-webkit-tap-highlight-color:transparent");
  includes(files.css, "user-select:none");
});
check("keyboard-visible focus is preserved", () => includes(files.css, "button:focus-visible"));
check("URLs in messages are safely linkified", () => {
  includes(files.app, "function linkifyText(value)");
  includes(files.app, "rel='noopener noreferrer'");
  includes(files.app, "linkifyText(message.text)");
});
check("backend defines the attachment escaping helper used before voice playback", () => {
  includes(files.backend, 'const esc = value => bridge.escapeHTML(String(value == null ? "" : value));');
  includes(files.backend, 'name=esc(message.attachmentName||"Attachment")');
});

check("message long-press is responsive and a held voice note cannot start playback", () => {
  includes(files.app, 'event.target.closest(".message-attachment-open.voice-message-open")');
  includes(files.app, "},500);");
  includes(files.app, "let messageHoldTriggeredRow = null;");
  includes(files.app, "if(audio&&!audio.paused)audio.pause();");
  includes(files.app, "Run at document capture before backend.js handles a voice attachment click.");
  includes(files.app, "#message-selection-toolbar,#message-reaction-picker,#popup-menu,#dialog-backdrop");
  includes(files.app, "dismissMessageSelection(false);");
});
check("sent text messages can be edited and the UI displays an edited marker", () => {
  includes(files.app, "data-dialog-action='save-edited-message'");
  includes(files.app, 'action==="edit-message"');
  includes(files.backend, "editBackendMessage=editMessage");
  includes(files.backend, "editedAt=new Date().toISOString()");
  includes(files.backend, ".update({body,edited_at:editedAt})");
  includes(files.app, "message-edited-label");
});
check("pinning a message supports jumping to it and unpinning it", () => {
  includes(files.app, 'label:isPinned?"Unpin message":"Pin message"');
  includes(files.app, 'action==="pin-message"');
  includes(files.app, 'action==="pinned-preview"');
  includes(files.app, 'row.scrollIntoView({behavior:"smooth",block:"center"})');
  includes(files.app, "wa_pinned_messages_");
  includes(files.app, "persistPinnedMessage(chat.id,chat.pinnedMessage)");
  includes(files.app, "const pins=readPinnedMessages()");
});
check("videos can be uploaded and played in a private attachment preview", () => {
  excludes(files.backend, "Video attachments are not enabled by the current secure storage policy");
  includes(files.backend, 'else if(mime.startsWith("video/"))preview="<video');
  includes(files.app, 'image:"image/*,video/*"');
});
check("poll and event workflows have local fallbacks as well as backend persistence", () => {
  includes(files.app, "function sendLocalPoll()");
  includes(files.app, "function sendLocalEvent()");
  includes(files.app, "function voteLocalPoll(");
  includes(files.app, "function respondLocalEvent(");
  includes(files.backend, "async function sendPoll()");
  includes(files.backend, "async function sendEvent()");
});
check("call speaker and mute controls show white only while enabled", () => {
  includes(files.calls,"button.classList.toggle(\"active\",muted)");
  includes(files.calls,"button.classList.toggle(\"active\",speakerOn)");
  includes(files.css,".wa-call-control.active,.video-call .wa-call-control.active");
  includes(files.css,"background:#fff!important");
  includes(files.css,"color:#075e54!important");
});
check("attachment menu dispatches polls, events and contact sharing to working dialogs", () => {
  includes(files.app,'"share-contact","create-poll","create-event","find-friends"].includes(action)');
  includes(files.app,'if(action==="create-poll"){');
  includes(files.app,'bindComposerDialogAction("send-poll")');
  includes(files.app,'if(action==="create-event"){');
  includes(files.app,'bindComposerDialogAction("send-event")');
  includes(files.app,'if(action==="share-contact"){showShareContactDialog();return;}');
  includes(files.app,'if(action==="send-poll"){');
  includes(files.app,'if(action==="send-event"){');
});
check("contact removal displays a warning and does not delete the person's account", () => {
  includes(files.app, "This hides the contact and removes the conversation from this device only.");
  includes(files.app, "It does not delete their account");
  includes(files.app, "data-dialog-action='remove-contact-local'");
});
check("locked-screen call alerts repeat and delayed incoming calls are not dropped after 45 seconds", () => {
  includes(files.calls, "callPushReminderTimer");
  includes(files.calls, "},12000);");
  includes(files.calls, 'body:{action:"notify-call",callId:expectedId}');
  includes(files.calls, "await withCallTimeout(");
  includes(files.calls, "Background call alert dispatch timed out.");
  excludes(files.calls, "Date.now()-Date.parse(row.created_at)>45000");
  excludes(files.calls, "Date.now()-Date.parse(data.created_at)>45000");
  excludes(files.calls, "Date.now()-Date.parse(call.created_at)>45000");
  includes(files.sw, "requireInteraction: kind === \"call\"");
  includes(files.sw, "silent: false");
});
check("incoming call ringtones support a persistent custom MP3 and a loud built-in tone", () => {
  includes(files.app, '["phone","Ringtone","Choose a built-in tone or select an MP3 for incoming calls.","ringer"]');
  includes(files.app, "id='wa-ringtone-file-input'");
  includes(files.app, "data-action='preview-ringtone'");
  includes(files.app, "data-action='select-ringtone-file'");
  includes(files.calls, 'indexedDB.open(RINGTONE_DB_NAME,1)');
  includes(files.calls, 'async function setCustomRingtone(file)');
  includes(files.calls, 'function createBuiltInRingtone()');
  includes(files.calls, 'function stopIncomingRingtone()');
  includes(files.calls, 'setRingtoneVolume,');
});
check("incoming calls start ringing and the top Accept action queues until the offer arrives", () => {
  includes(files.calls, 'void startIncomingRingtone();');
  includes(files.calls, 'setPendingNotificationAction({kind:"call",callId:String(activeCall.id),action:"accept"});');
  includes(files.calls, "data-wa-call='accept' aria-label='Accept call'>Accept</button>");
  assert.ok(!files.calls.includes('(waiting?"disabled":"")'), "Accept must remain available while the caller prepares the offer");
  includes(files.calls, 'stopIncomingRingtone();');
});
check("call notifications request an audible, vibrating alert and show actionable details", () => {
  includes(files.sw, 'silent: false');
  includes(files.sw, 'vibrate: kind === "call"');
  includes(files.sw, 'actions: kind === "call"');
  includes(files.calls, 'vibrate:[1200,350,1200,350,1600]');
});
check("notification onboarding prompt is only scheduled once per hydration", () => {
  assert.equal((files.backend.match(/promptNotificationSetup\(\);\},650/g)||[]).length, 1);
});


check("slow session restoration preserves sign-in and offers retry instead of showing signup", () => {
  includes(files.backend, "const {data,error}=await db.auth.getSession()");
  includes(files.backend, "finishStartup(false)");
  includes(files.backend, "finishStartup(true)");
  includes(files.backend, "showStartupRecovery(safeError(error");
  includes(files.backend, "Your account session has not been cleared");
  includes(files.html, "window.waShowStartupRecovery = function(message)");
  includes(files.html, "Retry connection");
  includes(files.backend, 'window.dispatchEvent(new Event("wa-startup-finished"))');
});
check("custom ringtone gain supports 300 percent and loops until call state changes", () => {
  includes(files.calls, "value>=25&&value<=300?value:300");
  includes(files.calls, "gain.gain.value=getRingtoneVolume()/100");
  includes(files.calls, "audio.loop=true");
  includes(files.calls, "Keep incoming audio looping until answered or ended.");
  excludes(files.calls, "No answer. Call ended after 45 seconds.");
  includes(files.app, "max='300'");
});

check("voice notes use inline audio playback", () => {
  includes(files.backend, "wa-inline-voice-audio");
  includes(files.backend, "createSignedUrl(message.attachmentPath,120)");
  includes(files.backend, 'action==="open-attachment"');
});
check("incoming realtime messages append without replacing the active composer or draft", () => {
  const start=files.backend.indexOf("function insertMessageIntoUI");
  const end=files.backend.indexOf("function isBackendUserOnline",start);
  const source=files.backend.slice(start,end);
  includes(source,"bridge.appendBackendMessage(msg,chat)");
  excludes(source,"bridge.renderMain();requestAnimationFrame");
  includes(source,"if(!appended)renderMainSafely();");
  includes(files.backend,"function renderMainSafely()");
  includes(files.backend,"renderMainSafely();");
  includes(files.app,"draftSnapshot");
  includes(files.app,"appendBackendMessage: (message,chat)");
});
check("typing and voice recording activity use ephemeral realtime signals and animated indicators", () => {
  includes(files.backend,'event:"chat-activity"');
  includes(files.backend,'chat_id:chat.type==="group"?String(chat.id):String(me.id)');
  includes(files.backend,'setChatActivity("recording",true,chat)');
  includes(files.app,"wa-activity-dots");
  includes(files.app,"wa-activity-wave");
  includes(files.css,"@keyframes wa-typing-dot");
  includes(files.css,"@keyframes wa-activity-wave");
});
check("outgoing call status requires a confirmed incoming-call display, not online presence", () => {
  includes(files.calls,'activeCall.peerRinging?"Ringing…":"Calling…"');
  includes(files.calls,"startOutgoingReachabilityPolling");
  includes(files.calls,'action:"call-reachability"');
  excludes(files.calls,"bridge.isBackendUserOnline");
  includes(files.calls,'action:"confirm-call-ringing"');
  includes(files.calls,"startIncomingRingingAcknowledgement");
  includes(files.push,"notification_api_resolved_at");
  includes(files.push,'body.action === "confirm-call-ringing"');
  includes(files.push,'body.action === "call-reachability"');
  includes(files.push,'probe_id: callId');
  includes(files.sw,'reportCallTestReceipt(probeId, "shown")');
  includes(files.nativeMessaging,"reportCallPushShown");
  includes(files.nativeMessaging,'body.put("stage", "shown")');
  includes(files.nativeNotifications,"return showCall(context, data);");
});

check("voice notes play inside the message bubble with duration and waveform progress", () => {
  includes(files.app,"data-duration-ms");
  includes(files.app,"voiceDurationLabel");
  includes(files.backend,"audio.className=\"wa-inline-voice-audio\"");
  includes(files.backend,"updateVoicePlaybackUI");
  includes(files.backend,"audio.addEventListener(\"timeupdate\"");
  includes(files.backend,"pauseOtherVoicePlayers");
  includes(files.css,".wa-inline-voice-audio{display:none!important}");
  includes(files.css,".voice-waveform i.played");
});
check("incoming messages and read receipts do not interrupt an active voice recording", () => {
  excludes(files.backend,'if(String(bridge.getSelectedChatId?bridge.getSelectedChatId():"")===String(chat.id))bridge.renderMain();');
  includes(files.backend,'bridge.updateBackendMessageReadStatus(pending.map(m=>m.id))');
  includes(files.backend,'window.addEventListener("wa-conversation-rendered"');
  includes(files.app,'new CustomEvent("wa-conversation-rendered"');
});
check("video calls include speaker output control and camera switching has facing-mode fallbacks", () => {
  includes(files.calls,"data-wa-call='switch-camera'");
  includes(files.calls,"data-wa-call='speaker'");
  includes(files.calls,'facingMode:{exact:nextFacing}');
  includes(files.calls,"sender.replaceTrack(newTrack)");
});
check("call setup has an early ICE fallback and bounded connection timeout", () => {
  includes(files.calls,"connection.oniceconnectionstatechange");
  includes(files.calls,"armInitialRelayFallback");
  includes(files.calls,"triggerIceFallback");
  includes(files.calls,"},10000);");
  includes(files.calls,"},CALL_RECONNECT_GRACE_MS);");
});
check("video calls support camera switching and use a reduced 480p frame budget", () => {
  includes(files.calls,"data-wa-call='switch-camera'");
  includes(files.calls,"async function switchCamera()");
  includes(files.calls,"sender.replaceTrack(newTrack)");
  includes(files.calls,"width:{ideal:640,max:640}");
  includes(files.calls,"frameRate:{ideal:20,max:24}");
  includes(files.calls,"maxFramerate=20");
});
check("call audio uses direct WebRTC playback and supported echo/noise processing", () => {
  includes(files.calls,"noiseSuppression:{ideal:true}");
  includes(files.calls,"echoCancellation:{ideal:true}");
  includes(files.calls,"element.muted=false");
  excludes(files.calls,"callOutputAudioContext");
  excludes(files.calls,"callOutputMakeupGain");
});
check("Android recovers the shell if the WebView renderer exits during a call", () => {
  includes(files.nativeActivity,"onRenderProcessGone");
  includes(files.nativeActivity,"RENDERER_PRIORITY_BOUND");
  includes(files.nativeActivity,"FLAG_ACTIVITY_CLEAR_TASK");
});
check("the call header has no top-right X while the regular hang-up action remains", () => {
  excludes(files.calls,"wa-call-close");
  includes(files.calls,"data-wa-call='minimize'");
  includes(files.calls,"data-wa-call='end'");
});
check("read receipt setting prevents database reads when disabled", () => includes(files.backend, "if(!stillVisible()||settings.readReceipts===false)return;"));
check("read ticks have distinct grey and blue states", () => {
  includes(files.css, ".message-read-status.is-read");
  includes(files.css, ".message-read-status:not(.is-read)");
  includes(files.app, 'const isRead=message.status==="read"');
  includes(files.app, 'const tickIcon=isQueued?"clock":isFailed?"x":isDelivered?"checks":"check"');
  includes(files.app, 'const tickClass=isQueued?"is-queued":isFailed?"is-failed":isRead?"is-read":isDelivered?"is-delivered":"is-sent"');
});
check("message date separators distinguish today and yesterday", () => {
  includes(files.app, 'return "TODAY"');
  includes(files.app, 'return "YESTERDAY"');
});
check("notification opt-in requests browser permission", () => includes(files.app, "Notification.requestPermission()"));
check("message notification preferences are mapped to persisted settings", () => {
  includes(files.app, "messageNotifications:false,groupNotifications:false,callNotifications:false");
  includes(files.app, "window.waBackendEnablePush(state.settings)");
});
check("push subscriptions are registered through Supabase", () => {
  includes(files.backend, 'action:"public-key"');
  includes(files.backend, 'action:"subscribe"');
  includes(files.backend, "pushManager.subscribe");
});
check("sender triggers push for inserted messages", () => includes(files.backend, 'dispatchServerPush("notify-message",{messageId:data.id})'));
check("poll and event messages also trigger background notifications", () => {
  const count = files.backend.split('dispatchServerPush("notify-message"').length - 1;
  assert.ok(count >= 5, "text, forwarded, attachment/voice, poll and event messages should trigger push");
  includes(files.backend, 'say("Poll sent.');
  const eventStart = files.backend.indexOf("async function sendEvent");
  const eventEnd = files.backend.indexOf("async function respondToEvent", eventStart);
  assert.ok(eventStart >= 0 && eventEnd > eventStart, "event-send handler must exist");
  includes(files.backend.slice(eventStart, eventEnd), 'dispatchServerPush("notify-message",{messageId:message.id})');
});
check("push Edge Function authenticates users and validates message ownership", () => {
  includes(files.push, "admin.auth.getUser(token)");
  includes(files.push, 'message.sender_id !== userId');
  includes(files.push, 'call.caller_id !== userId');
});
check("push Edge Function sends Web Push requests", () => {
  includes(files.push, "webPush.sendNotification");
  includes(files.push, 'preferenceColumn === "calls_enabled"');
});
check("push and click events are handled by the service worker", () => {
  includes(files.sw, 'self.addEventListener("push"');
  includes(files.sw, 'self.addEventListener("notificationclick"');
  includes(files.sw, 'target.searchParams.set("waPushAction", action)');
});
check("incoming calls have an early top banner with accept/decline", () => {
  includes(files.calls, "wa-incoming-call-banner");
  includes(files.calls, "data-wa-call='accept'");
  includes(files.calls, "data-wa-call='decline'");
});
check("outgoing calls acquire local media before creating a call row or alerting the peer", () => {
  const start = files.calls.indexOf("async function startCall");
  const end = files.calls.indexOf("async function receiveSignal", start);
  const source = files.calls.slice(start, end);
  const mediaPrompt = source.indexOf('await userMediaWithTimeout(mediaType==="video",20000)');
  const insert = source.indexOf('from("aeroshell_calls")');
  const push = source.indexOf('action:"notify-call"');
  const nativeAudio = source.indexOf("beginNativeCallAudioSession()");
  assert.ok(start >= 0 && end > start, "startCall function must exist");
  assert.ok(mediaPrompt >= 0 && insert > mediaPrompt, "capture must succeed before creating a remote call row");
  assert.ok(push > insert, "the remote call alert must happen after the local call row and successful capture");
  assert.ok(nativeAudio >= 0 && nativeAudio < mediaPrompt, "native communication audio routing must be ready before microphone capture");
  includes(source, "Notify the callee after local media is ready");
});
check("native Android manifest declares audio-settings permission for WebRTC routing", () => {
  includes(files.nativeManifest, 'android.permission.RECORD_AUDIO');
  includes(files.nativeManifest, 'android.permission.MODIFY_AUDIO_SETTINGS');
  includes(files.nativeActivity, 'private synchronized boolean beginNativeCallAudio(boolean useSpeaker)');
  includes(files.nativeActivity, '@JavascriptInterface public boolean beginCallAudio(boolean useSpeaker)');
  includes(files.nativeActivity, 'return false;');
});
check("incoming calls acquire microphone before switching Android to communication audio mode", () => {
  const start = files.calls.indexOf("async function acceptCall");
  const end = files.calls.indexOf("async function notifyCallEnded", start);
  const source = files.calls.slice(start, end);
  const mediaPrompt = source.indexOf('await userMediaWithTimeout(call.media_type==="video",20000)');
  const nativeAudio = source.indexOf("beginNativeCallAudioSession()");
  assert.ok(mediaPrompt >= 0 && nativeAudio >= 0 && nativeAudio < mediaPrompt, "acceptCall must prepare native audio mode before opening the microphone");
});
check("transient Android audio capture failures retry with delayed default constraints", () => {
  includes(files.calls, 'await new Promise(resolve=>setTimeout(resolve,350))');
  includes(files.calls, 'await new Promise(resolve=>setTimeout(resolve,650))');
  includes(files.calls, "released. Wait briefly, then retry with default capture constraints.");
});
check("call notification action can be queued until offer arrives", () => {
  includes(files.calls, "runPendingNotificationAction");
  includes(files.calls, "handleNotificationAction");
});
check("native Android FCM token registration is authenticated and preference-aware", () => {
  includes(files.backend, 'action:"register-android-token"');
  includes(files.backend, "window.waBackendRegisterAndroidPushToken=registerNativeAndroidPushToken");
  includes(files.backend, "unregister-android-token");
  includes(files.backend, "window.__waNativeFCMToken");
});
check("background call-test diagnostics record service-worker receipt and display stages", () => {
  includes(files.sw, 'reportCallTestReceipt(probeId, "received")');
  includes(files.sw, 'reportCallTestReceipt(probeId, "shown")');
  includes(files.push, 'body.action === "push-receipt"');
  includes(files.push, "push_event_received_at");
  includes(files.push, "notification_api_resolved_at");
});
check("background call alerts always show, retry transient push errors, and can be tested", () => {
  includes(files.sw, "if (kind !== \"call\" && clients.some");
  includes(files.sw, "const isCallTest = kind === \"call\" && data.test === true");
  includes(files.push, 'body.action === "test-call-push"');
  includes(files.push, "attempt < 2");
  includes(files.push, "urgency: preferenceColumn === \"calls_enabled\" ? \"high\" : \"normal\"");
  includes(files.push, "Background call alert test. Check sound, vibration and lock-screen display.");
  includes(files.push, "subscriptions: subscriptions.length");
  includes(files.app, "switch to Facebook now and leave WhatsApp closed");
  includes(files.app, '["phone","Test call alert"');
  includes(files.app, 'if(title==="Test call alert")');
  includes(files.backend, "window.waBackendTestCallPush=testCallPush;");
  includes(files.app, "window.waBackendTestCallPush(8)");
  includes(files.backend, "delaySeconds:delay");
  includes(files.push, "body.delaySeconds");
  includes(files.push, "setTimeout(resolve, delaySeconds * 1000)");
  includes(files.push, "[whatsapp-push] Incoming-call delivery result");
  includes(files.push, "[whatsapp-push] Background call-test result");
});
check("redesigned conversation-card startup retains session recovery and exits only after startup", () => {
  includes(files.html, 'class="boot-stage"');
  includes(files.html, 'class="boot-thread-card boot-thread-one"');
  includes(files.html, 'class="boot-wave"');
  includes(files.html, 'class="boot-progress"');
  includes(files.html, 'id="boot-recovery-message"');
  includes(files.html, ".boot-screen.is-leaving");
  includes(files.html, "boot-progress-travel 1.35s cubic-bezier(.45,0,.35,1) infinite");
  includes(files.backend, 'boot.classList.add("is-leaving")');
  includes(files.backend, 'window.dispatchEvent(new Event("wa-startup-finished"))');
});
check("Add contact opens account-directory search from the attachment popup", () => {
  includes(files.app, '{icon:"user-plus",label:"Add contact",action:"find-friends"}');
  includes(files.app, 'if(action==="find-friends"){createNewChatDialog();return;}');
  includes(files.app, 'function createNewChatDialog()');
  includes(files.app, "id='friend-search-submit'");
});
check("speaker and microphone selected states remain white only while active", () => {
  includes(files.calls, 'button.classList.toggle("active",muted)');
  includes(files.calls, 'button.classList.toggle("active",speakerOn)');
  includes(files.css, '.wa-call-control[data-wa-call="mute"].active');
  includes(files.css, '.wa-call-control[data-wa-call="speaker"].active');
  includes(files.css, 'background:#fff!important');
});
check("audio-call Speaker and Mute buttons expose enabled state and white selection styling", () => {
  includes(files.calls, "aria-pressed=");
  includes(files.calls, 'button.setAttribute("aria-pressed",muted?"true":"false")');
  includes(files.calls, 'button.setAttribute("aria-pressed",speakerOn?"true":"false")');
  includes(files.css, '.wa-call-control[data-wa-call="mute"].active');
  includes(files.css, '.wa-call-control[data-wa-call="speaker"].active');
  includes(files.css, "background:#fff!important");
});
check("attachment popup Poll, Event and Contact actions have a direct click handler", () => {
  includes(files.app, 'menu.addEventListener("click",event=>');
  includes(files.app, 'runMenuAction(button.dataset.menuAction,findChat(menuChatId)||currentChat())');
  includes(files.app, 'bindComposerDialogAction("send-poll")');
  includes(files.app, 'bindComposerDialogAction("send-event")');
  includes(files.app, 'backdrop.addEventListener("click",event=>');
  includes(files.app, 'handleAction("share-contact-to-chat",button)');
});
check("create and manage list menu actions pass a dataset-safe element", () => {
  includes(files.app, 'if(action==="new-list"){handleAction(action,{dataset:{}});return;}');
  includes(files.app, 'if(action==="manage-lists"){handleAction(action,{dataset:{}});return;}');
  includes(files.app, "data-action='new-list'>Create list</button>");
});
check("status expiry uses the database clock and dark mode includes global overlays", () => {
  excludes(files.featureGaps, "expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()");
  includes(files.featureGaps, "content_type: type };");
  includes(files.app, 'document.documentElement.classList.toggle("theme-dark",darkTheme)');
  includes(files.css, "html.theme-dark .dialog-content");
});
check("polls and events retain their Supabase create, vote and RSVP workflows", () => {
  includes(files.app, "sendBackendPoll");
  includes(files.app, "sendBackendEvent");
  includes(files.backend, "async function sendPoll()");
  includes(files.backend, "async function votePoll(");
  includes(files.backend, "async function sendEvent()");
  includes(files.backend, "async function respondToEvent(");
});
check("audio calls provide speaker-volume, mute and end controls", () => {
  includes(files.calls, "data-wa-call='speaker'");
  includes(files.calls, "data-wa-call='mute'");
  includes(files.calls, "data-wa-call='end'");
});
check("landscape phone layout focuses the open conversation", () => {
  includes(files.app, "mobile-landscape");
  includes(files.css, ".mobile-landscape.mobile-conversation-open .chat-sidebar");
});
check("linked devices are registered and can be revoked in Supabase", () => {
  includes(files.backend, 'from("whatsapp_linked_devices")');
  includes(files.backend, "async function revokeLinkedDevice");
  includes(files.backend, "setInterval(async()");
});
check("push tables are protected with row-level security", () => {
  includes(files.pushMigration, "enable row level security");
  includes(files.pushMigration, "revoke all on table");
});
check("linked device records have per-user RLS policies", () => {
  includes(files.deviceMigration, "auth.uid() = user_id");
  includes(files.deviceMigration, "whatsapp_linked_devices_update_own");
});
check("Supabase profile edit is intercepted by backend update", () => {
  includes(files.backend, 'dialogAction==="save-profile"');
  includes(files.backend, "async function updateProfile");
});
check("communities have real create and membership functions", () => {
  includes(files.backend, "async function createCommunity");
  includes(files.backend, "async function setCommunityMembership");
});
check("Android notification switches sync Messages, Groups and Calls push preferences", () => {
  includes(files.app, 'nativeAndroidNotificationsEnabled(settingKey="callNotifications")');
  includes(files.app, 'supportedKeys=["messageNotifications","groupNotifications","callNotifications"]');
  includes(files.push, 'sendAndroidPushToUsers(recipientIds, preferenceColumn, pushPayload)');
  includes(files.push, '.eq(preferenceColumn, true)');
  includes(files.nativeNotifications, 'MESSAGE_CHANNEL_ID = "wa_messages_v2"');
});
check("signed-in attachments use shared secure storage", () => {
  includes(files.app, 'bridge.uploadBackendAttachment(file,{type:"file"');
  includes(files.backend, 'bridge.uploadBackendAttachment=uploadStoredAttachment');
  includes(files.backend, 'db.storage.from(ATTACHMENT_BUCKET).upload(path,uploadFile');
});
check("signed-in events and polls use shared backend workflows", () => {
  includes(files.app, 'sendBackendPoll==="function"');
  includes(files.app, 'sendBackendEvent==="function"');
  includes(files.backend, 'bridge.sendBackendPoll=sendPoll');
  includes(files.backend, 'bridge.sendBackendEvent=sendEvent');
  includes(files.backend, 'bridge.voteBackendPoll=votePoll');
  includes(files.backend, 'bridge.respondBackendEvent=respondToEvent');
});
check("lock-screen calls do not dismiss the keyguard or auto-open the main app", () => {
  excludes(files.incomingActivity, "FLAG_DISMISS_KEYGUARD");
  excludes(files.incomingActivity, 'handler.postDelayed(fallbackRunnable, 60000)');
  includes(files.incomingActivity, 'launch.putExtra("waNativeIncomingCall", !"decline".equals(action))');
  includes(files.nativeActivity, '!"decline".equalsIgnoreCase(uri.getQueryParameter("waPushAction"))');
});
check("background push delivery failures do not show a caller-facing call error", () => {
  excludes(files.calls, "its background notification could not be confirmed");
  includes(files.calls, "continuing call setup:");
});
check("call-ended push dismisses matching Android and browser incoming-call UI", () => {
  includes(files.calls, 'action:"notify-call-ended"');
  includes(files.push, "async function notifyCallEnded(");
  includes(files.push, 'body.action === "notify-call-ended"');
  includes(files.sw, 'if (kind === "call-ended")');
  includes(files.nativeNotifications, '"call-ended".equals(kind)');
  includes(files.nativeNotifications, 'endIncomingCall(context, value(data, "callId", ""))');
});
check("native Accept actions reach the call controller after WebView startup", () => {
  includes(files.nativeActivity, "rememberPendingNativeCallAction(intent, url);");
  includes(files.nativeActivity, "dispatchPendingNativeCallAction");
  includes(files.nativeActivity, "api.handleNotificationAction(action)");
  includes(files.calls, "window.WhatsAppCalls={");
  includes(files.calls, "if(pending&&pending.kind===\"call\"&&pending.callId)");
});
check("cold-start Accept restores the exact call before chat hydration", () => {
  includes(files.calls, "async function restorePendingNotificationAction()");
  includes(files.calls, 'eq("id",pending.callId).eq("callee_id",current.id).maybeSingle()');
  includes(files.calls, "await showIncomingCallRecord(row);");
  includes(files.calls, "incomingOffer=offers[0];seenSignals.add(offers[0].id);phase=\"incoming\";acceptRequested=false;");
  includes(files.calls, "restorePendingNotificationAction,");
  includes(files.backend, "void window.WhatsAppCalls.restorePendingNotificationAction()");
  assert.ok(files.backend.indexOf("restorePendingNotificationAction()") < files.backend.indexOf("await loadData(false);"));
});
check("nonessential linked-device and FCM registration cannot block call startup", () => {
  includes(files.backend, "void registerCurrentDevice().catch");
  includes(files.backend, "void registerNativeAndroidPushToken(nativeToken");
  excludes(files.backend, "try{if(!(await registerCurrentDevice()))return;}");
});
check("service-worker activation does not reload the app during incoming call recovery", () => {
  excludes(files.html, 'navigator.serviceWorker.addEventListener("controllerchange"');
  excludes(files.html, "navigator.serviceWorker.addEventListener(\"controllerchange\"");
});
check("call action presence is exported for startup gating", () => {
  includes(files.calls, "hasPendingNotificationAction:()=>!!pendingNotificationAction");
  includes(files.backend, "hasPendingNotificationAction&&window.WhatsAppCalls.hasPendingNotificationAction()");
});
check("native Accept recovers exact call even when a stale call object exists", () => {
  includes(files.calls, "showIncomingCallRecord(target,{force:true})");
  includes(files.calls, "pendingRecoveryPromise");
  includes(files.calls, "if(activeCall&&String(activeCall.id)!==String(target.id))");
});
check("incoming call screen renders before caller profile lookup finishes", () => {
  const start=files.calls.indexOf("async function showIncomingCallRecord");
  const end=files.calls.indexOf("function mediaPermissionError",start);
  const source=files.calls.slice(start,end);
  assert.ok(source.indexOf("activeCall=Object.assign")<source.indexOf("client.from(\"aeroshell_profiles\")"));
  includes(source,"return activeCall;");
});
check("call Accept does not select a chat while call restoration is pending", () => {
  includes(files.backend,"callActionPending");
  includes(files.backend,"if(targetId&&!callActionPending)");
  includes(files.backend,"else if(targetId&&callActionPending)");
});
check("call-transition Edge Function parses one Bearer prefix", () => {
  includes(files.push,'authHeader.toLowerCase().startsWith("bearer ")');
  includes(files.push,'authHeader.slice(7).trim()');
});
check("auth bootstrap waits for the exact pending incoming call before showing Chats", () => {
  includes(files.backend, "hasPendingNotificationAction&&window.WhatsAppCalls.hasPendingNotificationAction()");
  includes(files.backend, "await withTimeout(window.WhatsAppCalls.subscribe(),6500");
  includes(files.calls, "async function recoverPendingNotificationCall(current,client)");
  includes(files.calls, "const restored=await recoverPendingNotificationCall(current,client);");
  includes(files.calls, 'target.status==="accepted"&&pending.action==="accept"');
});
check("native call actions force recovery during Android visibility transitions", () => {
  includes(files.calls, "pollIncomingCallState({force:true})");
  includes(files.calls, "(!options.force&&document.visibilityState===\"hidden\")");
  includes(files.calls, "hasPendingNotificationAction:()=>!!pendingNotificationAction");
});
check("call status Edge Function uses authenticated JWT for auth.uid trigger checks", () => {
  includes(files.push, "async function transitionCall(userId: string, body: any, authorization: string)");
  includes(files.push, 'global: { headers: { Authorization: "Bearer " + bearer } }');
  includes(files.push, 'userClient.from("aeroshell_calls")');
  includes(files.push, 'transitionCall(user.id, body, req.headers.get("Authorization") || "")');
});
check("pending native Accept survives URL cleanup and WebView/service-worker reloads", () => {
  includes(files.calls, 'const PENDING_CALL_ACTION_KEY="wa_pending_native_call_action_v1";');
  includes(files.calls, "localStorage.setItem(PENDING_CALL_ACTION_KEY");
  includes(files.calls, "pendingNotificationAction=readPendingNotificationAction()");
  includes(files.calls, "clearPendingNotificationAction();");
  includes(files.nativeActivity, "if (isCallLaunchIntent(intent, url) && pageLoaded)");
});
check("foreground Accept is applied after an earlier notification recovery finishes", () => {
  includes(files.calls, "function applyLatestNotificationAction(callId)");
  includes(files.calls, ".then(()=>applyLatestNotificationAction(callId))");
  includes(files.calls, 'latest.action==="accept"&&incomingOffer');
  includes(files.calls, "seenSignals.delete(data[0].id)");
  includes(files.calls, "seenSignals.add(offers[0].id)");
  includes(files.sw, 'clients.find(item => item.visibilityState === "visible" && item.focused)');
});
check("call start and accept clearly identify an unavailable internet connection", () => {
  includes(files.calls, 'const NO_INTERNET_MESSAGE="No internet connection. Connect to Wi-Fi or mobile data, then try again."');
  includes(files.calls, "navigator.onLine===false");
  includes(files.calls, "callFailureMessage(error");
});
check("Android notification Accept is persisted and retried until the call controller is ready", () => {
  includes(files.nativeActivity, "wa_pending_native_call_action_v1");
  includes(files.nativeActivity, "pendingNativeCallDispatchAttempts < 40");
  includes(files.nativeActivity, "dispatchPendingNativeCallAction();");
});
check("incoming call recovery resumes an already-accepted call after a WebView reload", () => {
  includes(files.calls, 'target.status==="accepted"&&pending.action==="accept"');
  includes(files.calls, 'row.status==="accepted"&&pendingMatches&&pending.action==="accept"');
  includes(files.calls, 'if(!activeCall||String(activeCall.id)!==String(target.id))await showIncomingCallRecord(target,{force:true});');
  includes(files.calls, "clearPendingNotificationAction();");
  includes(files.nativeActivity, "window.WhatsAppCalls&&window.WhatsAppCalls.resume");
});
check("accept, decline and hang-up use verified call-state transitions", () => {
  includes(files.calls, 'client.functions.invoke("whatsapp-push",{body:transitionBody})');
  includes(files.calls, "const connectedAtForEnd=nextStatus===\"ended\"?");
  includes(files.calls, "await withCallTimeout(callConnectedPromise,2500");
  includes(files.calls, 'await transitionCallStatus(call,"accepted",client,current)');
  includes(files.calls, 'await transitionCallStatus(call,"rejected")');
  includes(files.calls, 'const transition=call&&!String(call.id).startsWith("pending-")');
  includes(files.calls, 'transitionCallStatus(call,"ended")');
  includes(files.calls, 'cleanupLocal();');
  includes(files.calls, 'try{await transition;}');
  includes(files.push, "async function transitionCall(userId: string, body: any, authorization: string)");
  includes(files.push, 'body.action === "transition-call"');
  includes(files.push, 'call.callee_id !== userId');
  includes(files.push, "await notifyCallEnded(userId, { callId })");
});
check("chat attachment menu has a dedicated audio picker using private storage", () => {
  includes(files.app, '{icon:"music",label:"Audio",action:"pick-audio"}');
  includes(files.app, 'if(action==="pick-audio")');
  includes(files.app, 'audio:"audio/*"');
  includes(files.backend, 'db.storage.from(ATTACHMENT_BUCKET).upload(path,uploadFile');
});
check("TURN relay config respects Metered account region and includes all four transport routes", () => {
  excludes(files.turn, 'endpoint.searchParams.set("region", "asia")');
  includes(files.turn, "const seenEndpoints = new Set<string>()");
  includes(files.turn, '"turn:" + hostname + ":80"');
  includes(files.turn, '"turn:" + hostname + ":80?transport=tcp"');
  includes(files.turn, '"turn:" + hostname + ":443"');
  includes(files.turn, '"turns:" + hostname + ":443?transport=tcp"');
  includes(files.turn, "seenEndpoints.add(urls)");
});
check("Android call session acquires a bounded CPU wake lock and releases it on cleanup", () => {
  includes(files.nativeManifest, 'android.permission.WAKE_LOCK');
  includes(files.nativeActivity, "PowerManager.PARTIAL_WAKE_LOCK");
  includes(files.nativeActivity, "callCpuWakeLock.acquire(3L * 60L * 60L * 1000L)");
  includes(files.nativeActivity, "releaseCallCpuWakeLock();");
});
check("people search result buttons stay aligned inside responsive contact cards", () => {
  includes(files.app, "friend-search-result-card");
  includes(files.app, "friend-search-result-copy");
  includes(files.app, "friend-search-result-action");
  includes(files.css, "grid-template-columns:46px minmax(0,1fr) auto");
  includes(files.css, ".friend-search-result-action>button");
  includes(files.app, "data-action='send-contact-request'");
});
check("New Group and New Community remain available from the overflow menu", () => {
  includes(files.app, 'label:"New group",action:"new-group"');
  includes(files.app, 'label:"New community",action:"new-community"');
  includes(files.app, 'if(action==="new-group"){createGroupDialog();return;}');
  includes(files.app, 'if(action==="new-community"){createCommunityDialog();return;}');
  includes(files.backend, "aeroshell_create_group");
  includes(files.backend, "async function createCommunity");
});
check("chat attachment menu exposes polls, events, sharing contacts and adding contacts", () => {
  for (const action of ["pick-file","pick-image","pick-audio","camera","share-contact","find-friends","create-poll","create-event"]) includes(files.app, 'action:"' + action + '" '.trimEnd());
  includes(files.app, 'label:"Share contact"');
  includes(files.app, 'label:"Add contact"');
  includes(files.app, 'label:"Create poll"');
  includes(files.app, 'label:"Create event"');
  includes(files.app, 'if(action==="find-friends"){createNewChatDialog();return;}');
});
check("Communities and Channels have visible plus creation controls", () => {
  includes(files.app, "wa-create-community-plus");
  includes(files.app, "wa-create-community-cta");
  includes(files.app, "wa-create-channel-plus");
  includes(files.app, "wa-create-channel-cta");
  includes(files.css, ".wa-create-community-plus");
  includes(files.css, ".wa-create-channel-plus");
  includes(files.app, "data-action=\'new-channel\'");
});
check("channel creation keeps the Supabase create-and-follow backend flow", () => {
  includes(files.app, "function createChannelDialog()");
  includes(files.app, "data-dialog-action=\'create-channel\'");
  includes(files.app, 'if(action==="new-channel"){createChannelDialog();return;}');
  includes(files.backend, 'action==="new-channel"');
  includes(files.backend, "async function createChannel()");
  includes(files.backend, 'db.from("whatsapp_channels").insert');
  includes(files.backend, 'db.from("whatsapp_channel_follows").insert');
  includes(files.app, 'if(action==="create-channel")');
});
check("Camera is forced through Android native capture with an in-app camera fallback", () => {
  includes(files.app, "openCameraPreviewFallback");
  includes(files.app, "navigator.mediaDevices.getUserMedia");
  includes(files.app, "wa-camera-preview");
  includes(files.app, "captureCameraPreviewPhoto");
  includes(files.app, "forceNextCameraCapture()");
  includes(files.nativeActivity, "forceCameraCaptureOnNextChooser");
  includes(files.nativeActivity, "createCaptureIntent(params, forceCamera)");
  includes(files.nativeActivity, "window.__waCameraCaptureFallback");
  includes(files.nativeManifest, 'android.hardware.camera" android:required="false"');
});
check("Custom chat lists support selected chats, editing, filtering and account sync", () => {
  includes(files.app, "function openCustomListDialog(existingList)");
  includes(files.app, "name='custom-list-chat'");
  includes(files.app, 'filter.startsWith("list:")');
  includes(files.app, 'filter="list:"+String(saved.id)');
  includes(files.app, "openManageCustomListsDialog");
  includes(files.html, 'id="custom-filter-chips"');
  includes(files.app, "customLists:[]");
  includes(files.featureGaps, "syncCustomLists");
  includes(files.featureGaps, "whatsapp_custom_chat_lists");
});
check("Contact requests exposes a prominent responsive Find people button", () => {
  includes(files.app, "request-find-people-button");
  includes(files.app, "data-action='find-friends'");
  includes(files.css, ".request-find-people-button{");
});
check("New voice and video call selectors search accepted one-to-one contacts", () => {
  includes(files.calls, 'filter(person=>person.type==="person")');
  includes(files.calls, "wa-call-picker-search");
  includes(files.calls, "data-wa-call-person");
  includes(files.calls, "No matching contacts found.");
});
check("Channels opens on Your channels with separate Discover and Create actions", () => {
  includes(files.app, "Your channels");
  includes(files.app, "wa-channel-discover-wide");
  includes(files.app, "wa-create-channel-cta");
  includes(files.app, 'settingRow("channels","Channels","Create a channel or discover channels to follow","nav-channels")');
  includes(files.backend, "async function createChannel()");
});
check("Play Store and direct-install variants have separate update permissions", () => {
  includes(files.nativeGradle, "targetSdk 36");
  includes(files.nativeGradle, 'buildConfigField "boolean", "PLAY_STORE_BUILD", "true"');
  includes(files.nativeGradle, 'buildConfigField "boolean", "PLAY_STORE_BUILD", "false"');
  excludes(files.nativeManifest, "REQUEST_INSTALL_PACKAGES");
  includes(files.directManifest, "android.permission.REQUEST_INSTALL_PACKAGES");
  includes(files.nativeActivity, "isPlayStoreBuild()");
  includes(files.nativeActivity, "if (!BuildConfig.PLAY_STORE_BUILD) MainActivity.this.checkForUpdates()");
  includes(files.updater, "waNativePlayStoreBuild = true");
  includes(files.updater, "Google Play owns APK updates");
  includes(files.buildWorkflow, "bundlePlayRelease");
  includes(files.buildWorkflow, "whatsapp-native-play-store-aab");
});
check("push notifications never expose message text or attachment names", () => {
  includes(files.push, 'let notificationBody = "New message";');
  includes(files.push, 'notificationBody = "New group message";');
  excludes(files.push, "clean(message.body");
  excludes(files.push, "message.attachment_name");
});

check("installed Android APK bypasses the web download gate", () => {
  includes(files.html, "window.WhatsAppNativeAndroid.isNativeApp()");
  includes(files.html, 'params.has("waNativeApp")');
  includes(files.nativeActivity, 'HOME_URL = "https://whatsapp-for.vercel.app/?waNativeApp=1"');
});
check("call overlay has a full-screen native-app presentation", () => {
  includes(files.calls, "function renderCallOverlay(notice)");
  includes(files.calls, "wa-call-backdrop wa-call-fullscreen");
  includes(files.css, ".wa-call-backdrop,.wa-call-fullscreen{padding:0");
});

check("welcome screen is responsive across phones, tablets and desktop safe areas", () => {
  includes(files.html, "entry.css?v=whatsapp-entry-20261116c");
  includes(files.sw, "/entry.css?v=whatsapp-entry-20261116c");
  includes(files.sw, "whatsapp-ui-shell-v91");
  includes(files.entryCss, "env(safe-area-inset-top)");
  includes(files.entryCss, "env(safe-area-inset-bottom)");
  includes(files.entryCss, "@media (max-width: 880px)");
  includes(files.entryCss, "@media (max-width: 760px) and (orientation: landscape)");
  includes(files.entryCss, "@media (max-width: 420px)");
  includes(files.entryCss, "@media (max-height: 560px)");
  assert.equal((files.entryCss.match(/{/g)||[]).length, (files.entryCss.match(/}/g)||[]).length);
});
check("backgrounded chats refresh on resume and message notification taps open fresh data", () => {
  includes(files.backend, 'document.addEventListener("visibilitychange"');
  includes(files.backend, "window.waNativeAppResumed=scheduleForegroundRefresh");
  includes(files.backend, "return new Promise(resolve=>refreshWaiters.push(resolve))");
  includes(files.backend, "window.waBackend={client:db,load:()=>loadData(false),openMessageNotification");
  includes(files.app, "window.waBackend&&window.waBackend.openMessageNotification");
  includes(files.app, "scrollToMessage: (messageId) =>");
  includes(files.sw, "messageId: data.messageId");
  includes(files.sw, 'target.searchParams.set("waMessageId",String(data.messageId))');
  includes(files.backend, 'const targetMessageId=params.get("waMessageId")');
  includes(files.nativeNotifications, 'target.appendQueryParameter("waMessageId",messageId)');
});

check("dark mode covers app screens, details, mobile navigation and conversation wallpaper", () => {
  includes(files.app, 'conversation.style.background=darkTheme?"#0b141a"');
  includes(files.css, "html.theme-dark,html.theme-dark body,body.theme-dark");
  includes(files.css, ".theme-dark .mobile-nav");
  includes(files.css, ".theme-dark .details-content");
  includes(files.css, "color-scheme:dark");
  includes(files.html, '<meta name="color-scheme" content="light dark">');
});

check("WhatsApp retains local chat history and queues text while offline", () => {
  includes(files.backend, 'const OFFLINE_DB_NAME="wa-offline-cache-v1"');
  includes(files.backend, "function getOfflineSnapshot(userId)");
  includes(files.backend, "async function restoreOfflineSnapshot(me)");
  includes(files.backend, "async function queueOfflineMessage(chat,body,quote,payload)");
  includes(files.backend, "async function syncOfflineOutbox(userId)");
  includes(files.backend, 'window.addEventListener("online",()=>');
  includes(files.backend, 'status:"queued"');
  includes(files.backend, "if(!navigator.onLine)return await queueOfflineMessage(chat,body,quote,payload)");
  includes(files.backend, "primaryFeeds.some(result=>result&&result.error&&isNetworkFailure(result.error))");
  includes(files.backend, "const groupFeeds=[g,m,gm]");
});
check("Sent, delivered and read ticks use separate secure recipient receipts", () => {
  includes(files.backend, 'db.from("aeroshell_message_deliveries")');
  includes(files.backend, "async function markDeliveredForMessages(messageIds)");
  includes(files.backend, 'table:"aeroshell_message_deliveries"');
  includes(files.backend, 'msg.status="delivered"');
  includes(files.app, 'message.status==="delivered"');
  includes(files.app, 'message.status==="queued"');
  includes(files.app, 'message.status==="failed"');
  includes(files.offlineDeliveryMigration, "enable row level security");
  includes(files.offlineDeliveryMigration, "Recipients can record message delivery");
  includes(files.offlineDeliveryMigration, "Participants can read message delivery receipts");
});
check("Notification activation still carries the exact message and chat identifiers", () => {
  includes(files.sw, "messageId: data.messageId");
  includes(files.sw, 'target.searchParams.set("waChatId", String(data.chatId))');
  includes(files.sw, 'target.searchParams.set("waMessageId",String(data.messageId))');
  includes(files.backend, "async function openMessageNotification(chatId,messageId)");
  includes(files.backend, 'bridge.selectChat(target.id)');
});
console.log("\n" + passed + " passed, " + failed + " failed.");
if (failed) process.exitCode = 1;
