(() => {
  "use strict";
  const bridge = window.waAppBridge;
  if (!bridge) return;
  const $ = (selector, root = document) => root.querySelector(selector);
  const db = () => bridge.supabase;
  const me = () => bridge.getCurrentUser();
  const say = message => bridge.toast(message);
  const NO_INTERNET_MESSAGE="No internet connection. Connect to Wi-Fi or mobile data, then try again.";
  function isNetworkFailure(error){
    if(navigator.onLine===false)return true;
    const name=String(error&&error.name||"").toLowerCase();
    const message=[error&&error.message,error&&error.cause&&error.cause.message,error&&error.context&&error.context.message].filter(Boolean).join(" ").toLowerCase();
    return name==="networkerror"||name==="functionsfetcherror"||/failed to fetch|failed to send a request|network request failed|load failed|networkerror|internet connection|offline/.test(message);
  }
  function callFailureMessage(error,fallback){return isNetworkFailure(error)?NO_INTERNET_MESSAGE:(error instanceof Error?error.message:fallback);}
  const esc = value => bridge.escapeHTML(String(value == null ? "" : value));
  const root = () => {
    let element=$("#call-overlay-root");
    if(!element){element=document.createElement("div");element.id="call-overlay-root";document.body.appendChild(element);}
    return element;
  };
  let activeCall=null, phase="idle", pc=null, localStream=null, remoteStream=null;
  let directFallbackAttempted=false,directFallbackLocalStarted=false,directFallbackBusy=false,directFallbackRequested=false,directFallbackRequestSent=false,directFallbackRemoteReady=false,pendingDirectCandidates=[];
  let pendingRecoveryPromise=null;
  let incomingOffer=null, callChannel=null, channelUser="", pendingSignals=new Map(), seenSignals=new Set();
  let incomingPollTimer=null,incomingPollBusy=false,incomingPollUser="",incomingPollVisibilityHandler=null,incomingPollLastErrorAt=0;
  let callSignalPollTimer=null,callSignalPollBusy=false,callSignalPollGeneration=0,callSignalPollLastErrorAt=0;
  const CALL_RECONNECT_GRACE_MS=45000;
  let callTimer=null, ringTimer=null, callSetupTimer=null, callPushReminderTimer=null, outgoingReachabilityTimer=null, outgoingReachabilityBusy=false, incomingRingingAckTimer=null, incomingRingingAckBusy=false, iceDisconnectTimer=null, callStart=0, callConnectedAt="", callConnectedId="", callConnectedPromise=null, elapsed=0, muted=false, cameraOff=false, speakerOn=false, callMinimized=false, busy=false, cameraFacingMode="user", cameraSwitchBusy=false;
  const PENDING_CALL_ACTION_KEY="wa_pending_native_call_action_v1";
  const DIRECT_FALLBACK_ICE_SERVERS=[{urls:"stun:stun.relay.metered.ca:80"},{urls:"stun:stun.cloudflare.com:3478"},{urls:"stun:stun.l.google.com:19302"},{urls:"stun:stun1.l.google.com:19302"}];
  function configureDirectFallback(connection){
    if(!connection||typeof connection.setConfiguration!=="function")throw new Error("The WebRTC connection cannot be reconfigured for direct fallback.");
    // Preserve the original configuration, especially iceCandidatePoolSize.
    // WebRTC forbids changing the candidate-pool size after setLocalDescription().
    const current=typeof connection.getConfiguration==="function"?connection.getConfiguration():{};
    connection.setConfiguration(Object.assign({},current,{
      iceServers:DIRECT_FALLBACK_ICE_SERVERS,
      iceTransportPolicy:"all"
    }));
  }
  function readPendingNotificationAction(){
    try{
      const raw=localStorage.getItem(PENDING_CALL_ACTION_KEY);
      if(!raw)return null;
      const saved=JSON.parse(raw),age=Date.now()-Number(saved&&saved.savedAt||0);
      if(!saved||saved.kind!=="call"||!saved.callId||!["open","accept","decline"].includes(saved.action)||!Number.isFinite(age)||age<0||age>30*60*1000){
        localStorage.removeItem(PENDING_CALL_ACTION_KEY);return null;
      }
      return {kind:"call",callId:String(saved.callId),action:String(saved.action),savedAt:Number(saved.savedAt)};
    }catch(_){return null;}
  }
  function setPendingNotificationAction(action){
    if(!action||action.kind!=="call"||!action.callId||!["open","accept","decline"].includes(action.action))return;
    pendingNotificationAction={kind:"call",callId:String(action.callId),action:String(action.action),savedAt:Date.now()};
    try{localStorage.setItem(PENDING_CALL_ACTION_KEY,JSON.stringify(pendingNotificationAction));}catch(error){console.warn("[calls] Could not persist the pending call action:",error&&error.message||error);}
  }
  function clearPendingNotificationAction(){
    pendingNotificationAction=null;
    try{localStorage.removeItem(PENDING_CALL_ACTION_KEY);}catch(_){}
  }
  let pendingNotificationAction=readPendingNotificationAction(), acceptRequested=false;
const RINGTONE_DB_NAME="whatsapp-local-ringtones",RINGTONE_STORE_NAME="media";
  let ringtoneAudio=null,ringtoneObjectUrl="",ringtoneRequestId=0,ringtoneWanted=false,ringtoneStartPromise=null,previewRingtoneTimer=null,builtInRingtoneBlob=null;
  let ringtoneAudioContext=null,ringtoneGain=null,ringtoneCompressor=null,ringtoneSource=null;

  function openRingtoneDatabase(){return new Promise((resolve,reject)=>{if(!("indexedDB" in window)){reject(new Error("This browser cannot save a custom ringtone."));return;}const request=indexedDB.open(RINGTONE_DB_NAME,1);request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains(RINGTONE_STORE_NAME))request.result.createObjectStore(RINGTONE_STORE_NAME);};request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error||new Error("Could not open local ringtone storage."));request.onblocked=()=>reject(new Error("Ringtone storage is busy. Close other WhatsApp tabs and retry."));});}
  async function getSavedRingtone(){const database=await openRingtoneDatabase();return new Promise((resolve,reject)=>{const request=database.transaction(RINGTONE_STORE_NAME,"readonly").objectStore(RINGTONE_STORE_NAME).get("custom");request.onsuccess=()=>{const result=request.result||null;database.close();resolve(result);};request.onerror=()=>{const error=request.error||new Error("Could not load the saved ringtone.");database.close();reject(error);};});}
  async function setCustomRingtone(file){if(!file||typeof file.size!=="number")throw new Error("Choose an MP3 audio file first.");if(!/\.mp3$/i.test(String(file.name||"")))throw new Error("Select an .mp3 file for your ringtone.");if(file.size<1024||file.size>10*1024*1024)throw new Error("Choose an MP3 between 1 KB and 10 MB.");stopIncomingRingtone();const database=await openRingtoneDatabase();await new Promise((resolve,reject)=>{const transaction=database.transaction(RINGTONE_STORE_NAME,"readwrite");transaction.objectStore(RINGTONE_STORE_NAME).put({blob:file,name:String(file.name),type:file.type||"audio/mpeg",savedAt:Date.now()},"custom");transaction.oncomplete=resolve;transaction.onerror=()=>reject(transaction.error||new Error("Could not save this ringtone on the device."));transaction.onabort=()=>reject(transaction.error||new Error("Saving the ringtone was cancelled."));}).finally(()=>database.close());try{localStorage.setItem("wa_call_ringtone_name",String(file.name));}catch(_){}return getRingtoneInfo();}
  async function resetRingtone(){stopIncomingRingtone();const database=await openRingtoneDatabase();await new Promise((resolve,reject)=>{const transaction=database.transaction(RINGTONE_STORE_NAME,"readwrite");transaction.objectStore(RINGTONE_STORE_NAME).delete("custom");transaction.oncomplete=resolve;transaction.onerror=()=>reject(transaction.error||new Error("Could not reset the ringtone."));transaction.onabort=()=>reject(transaction.error||new Error("Resetting the ringtone was cancelled."));}).finally(()=>database.close());try{localStorage.removeItem("wa_call_ringtone_name");}catch(_){}return getRingtoneInfo();}
  function getRingtoneInfo(){let name="Built-in loud ringtone";try{name=localStorage.getItem("wa_call_ringtone_name")||name;}catch(_){}return{name,custom:name!=="Built-in loud ringtone",volume:getRingtoneVolume()};}
  function getRingtoneVolume(){try{const value=Number(localStorage.getItem("wa_call_ringtone_volume"));return Number.isFinite(value)&&value>=25&&value<=300?value:300;}catch(_){return 300;}}
  function setRingtoneVolume(value){const volume=Math.max(25,Math.min(300,Number(value)||300));try{localStorage.setItem("wa_call_ringtone_volume",String(volume));}catch(_){}if(ringtoneGain)ringtoneGain.gain.value=volume/100;else if(ringtoneAudio)ringtoneAudio.volume=1;return volume;}
  function closeRingtoneAudioGraph(){
    // Disconnect the ringtone graph but keep the AudioContext alive. A browser
    // unlock obtained from an ordinary user tap should remain available for the
    // next incoming call instead of being discarded after every ring.
    try{if(ringtoneSource)ringtoneSource.disconnect();if(ringtoneGain)ringtoneGain.disconnect();if(ringtoneCompressor)ringtoneCompressor.disconnect();}catch(_){}
    ringtoneGain=null;ringtoneCompressor=null;ringtoneSource=null;
  }
  function createBuiltInRingtone(){if(builtInRingtoneBlob)return builtInRingtoneBlob;const sampleRate=22050,duration=3.2,sampleCount=Math.floor(sampleRate*duration),dataLength=sampleCount*2,buffer=new ArrayBuffer(44+dataLength),view=new DataView(buffer);const write=(offset,value)=>{for(let i=0;i<value.length;i++)view.setUint8(offset+i,value.charCodeAt(i));};write(0,"RIFF");view.setUint32(4,36+dataLength,true);write(8,"WAVE");write(12,"fmt ");view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,sampleRate,true);view.setUint32(28,sampleRate*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);write(36,"data");view.setUint32(40,dataLength,true);for(let i=0;i<sampleCount;i++){const t=i/sampleRate,phase=t%duration,pulseStart=phase<0.46?0:phase>=0.66&&phase<1.12?0.66:-1;let sample=0;if(pulseStart>=0){const edge=phase-pulseStart,envelope=Math.max(0,Math.min(1,edge/0.018,(0.46-edge)/0.018));sample=(Math.sin(2*Math.PI*440*t)*0.46+Math.sin(2*Math.PI*480*t)*0.46)*envelope*0.94;}view.setInt16(44+i*2,Math.round(Math.max(-1,Math.min(1,sample))*32767),true);}builtInRingtoneBlob=new Blob([buffer],{type:"audio/wav"});return builtInRingtoneBlob;}
  async function attemptRingtonePlayback(blob,token){
    const url=URL.createObjectURL(blob),audio=new Audio(url);
    audio.loop=true;audio.preload="auto";audio.volume=1;ringtoneAudio=audio;ringtoneObjectUrl=url;
    try{
      const AudioContextClass=window.AudioContext||window.webkitAudioContext;
      if(AudioContextClass){
        let context=ringtoneAudioContext;
        if(!context||context.state==="closed"){context=new AudioContextClass();ringtoneAudioContext=context;}
        const source=context.createMediaElementSource(audio),gain=context.createGain(),compressor=context.createDynamicsCompressor();
        gain.gain.value=getRingtoneVolume()/100;compressor.threshold.value=-6;compressor.knee.value=6;compressor.ratio.value=12;compressor.attack.value=0.003;compressor.release.value=0.22;
        source.connect(gain);gain.connect(compressor);compressor.connect(context.destination);
        ringtoneSource=source;ringtoneGain=gain;ringtoneCompressor=compressor;
        if(context.state!=="running")await context.resume();
      }
      await audio.play();
      if(token!==ringtoneRequestId)return false;
      return true;
    }catch(_){
      closeRingtoneAudioGraph();
      if(ringtoneAudio===audio)ringtoneAudio=null;
      if(ringtoneObjectUrl===url)ringtoneObjectUrl="";
      try{audio.pause();audio.removeAttribute("src");audio.load();}catch(_){}
      URL.revokeObjectURL(url);
      return false;
    }
  }
  async function startIncomingRingtone(options={}){if(ringtoneAudio&&!ringtoneAudio.paused)return true;if(ringtoneStartPromise)return ringtoneStartPromise;const token=++ringtoneRequestId;ringtoneWanted=true;ringtoneStartPromise=(async()=>{let saved=null;try{saved=await getSavedRingtone();}catch(error){console.warn("Could not read custom ringtone:",error&&error.message||error);}if(token!==ringtoneRequestId||(!options.preview&&(!activeCall||phase!=="incoming")))return false;if(saved&&saved.blob){if(await attemptRingtonePlayback(saved.blob,token)){ringtoneWanted=false;return true;}if(token!==ringtoneRequestId)return false;}const played=await attemptRingtonePlayback(createBuiltInRingtone(),token);if(token===ringtoneRequestId)ringtoneWanted=!played;return played;})().finally(()=>{if(token===ringtoneRequestId)ringtoneStartPromise=null;});return ringtoneStartPromise;}
  function stopIncomingRingtone(){ringtoneRequestId++;ringtoneWanted=false;ringtoneStartPromise=null;if(previewRingtoneTimer!==null)clearTimeout(previewRingtoneTimer);previewRingtoneTimer=null;const audio=ringtoneAudio,url=ringtoneObjectUrl;ringtoneAudio=null;ringtoneObjectUrl="";closeRingtoneAudioGraph();if(audio){try{audio.pause();audio.removeAttribute("src");audio.load();}catch(_){}}if(url){try{URL.revokeObjectURL(url);}catch(_){}}}
  async function previewRingtone(){if(phase==="incoming")return startIncomingRingtone();stopIncomingRingtone();const played=await startIncomingRingtone({preview:true});if(played)previewRingtoneTimer=setTimeout(()=>{previewRingtoneTimer=null;if(phase==="idle")stopIncomingRingtone();},7000);return played;}
  function primeCallAudio(){
    const AudioContextClass=window.AudioContext||window.webkitAudioContext;
    if(!AudioContextClass)return;
    try{
      if(!ringtoneAudioContext||ringtoneAudioContext.state==="closed")ringtoneAudioContext=new AudioContextClass();
      if(ringtoneAudioContext.state!=="running")void ringtoneAudioContext.resume().catch(()=>{});

    }catch(_){}
  }
  document.addEventListener("pointerdown",()=>{primeCallAudio();if(phase==="incoming"&&ringtoneWanted)void startIncomingRingtone();},true);
  document.addEventListener("keydown",primeCallAudio,true);
  try{
    const params=new URLSearchParams(window.location.search);
    if(params.get("waPushKind")==="call"&&params.get("waCallId")){
      setPendingNotificationAction({kind:"call",callId:String(params.get("waCallId")),action:params.get("waPushAction")||"open"});
      params.delete("waPushKind");params.delete("waCallId");params.delete("waPushAction");
      history.replaceState(history.state,"",location.pathname+(params.toString()?"?"+params.toString():"")+location.hash);
    }
  }catch(_){}
  async function notifyIncomingCall(call,peer){
    const settings=bridge.getSettings?.()||{};
    if(!call||!peer||settings.callNotifications===false||typeof Notification==="undefined"||Notification.permission!=="granted")return;
    if(document.visibilityState==="visible"&&document.hasFocus())return;
    const tag="wa-call-"+String(call.id);
    const video=call.media_type==="video";
    const title="Incoming call · "+(peer.name||peer.username||"Contact");
    const options={body:(video?"Incoming video call":"Incoming voice call")+" · Answer or decline to respond",icon:"/icon-192.svg",badge:"/icon-192.svg",tag,renotify:false,requireInteraction:true,silent:false,vibrate:[1200,350,1200,350,1600],data:{kind:"call",callId:String(call.id),chatId:String(call.caller_id),url:"/?waCallId="+encodeURIComponent(String(call.id))},actions:[{action:"accept",title:"Accept"},{action:"decline",title:"Decline"}]};
    // A Web Push subscription does not prove that the push has already reached
    // this device. When Realtime delivers the call while this page is hidden,
    // show a same-tag fallback unless the service worker already displayed it.
    // This closes the gap where an existing subscription suppressed the only
    // in-page fallback even though the OS notification had not appeared yet.
    if("serviceWorker" in navigator){
      void navigator.serviceWorker.ready.then(async registration=>{
        try{
          if(typeof registration.getNotifications==="function"){
            const existing=await registration.getNotifications({tag});
            if(existing.length)return;
          }
        }catch(_){}
        await registration.showNotification(title,options);
      }).catch(error=>console.warn("[calls] Local background call-alert fallback failed:",error&&error.message||error));
    }else try{new Notification(title,options);}catch(_){}
  }
  function runPendingNotificationAction(){
    const pending=pendingNotificationAction;
    if(!pending||pending.kind!=="call"||!activeCall||activeCall.direction!=="incoming")return;
    if(pending.callId&&String(pending.callId)!==String(activeCall.id))return;
    if(pending.action==="accept"){
      if(phase!=="incoming")return;
      // A native Accept tap may arrive before the caller's offer has reached
      // Supabase/WebView. Keep the real call screen visible while we recover it.
      if(!incomingOffer){
        acceptRequested=true;
        renderCallOverlay("Connecting…");
        return;
      }
      void acceptCall();
      return;
    }
    if(pending.action==="decline"){
      void declineCall(false);return;
    }
    if(pending.action==="open")clearPendingNotificationAction();
  }
  function applyLatestNotificationAction(callId){
    const latest=pendingNotificationAction;
    if(!latest||latest.kind!=="call"||String(latest.callId)!==String(callId))return;
    if(activeCall&&String(activeCall.id)===String(callId)&&phase==="incoming"){
      if(latest.action==="decline"||(latest.action==="accept"&&incomingOffer)){runPendingNotificationAction();return;}
    }
    void pollIncomingCallState({force:true});
  }
  function handleNotificationAction(data){
    if(!data)return;
    if(data.kind==="call-ended"){
      if(activeCall&&(!data.callId||String(activeCall.id)===String(data.callId))){
        const wasOutgoing=activeCall.direction==="outgoing";
        cleanupLocal();
        if(wasOutgoing&&data.callStatus==="rejected")say("The other person declined the call.");
        else if(wasOutgoing)say("The call has ended.");
      }
      return;
    }
    if(data.kind!=="call")return;
    const callId=String(data.callId||""),action=data.action||"open";
    if(action==="accept"&&navigator.onLine===false){clearPendingNotificationAction();say(NO_INTERNET_MESSAGE);return;}
    setPendingNotificationAction({kind:"call",callId,action});
    const current=me(),client=db();
    if(current&&current.isSupabase&&client){
      void recoverPendingNotificationCall(current,client)
        .then(()=>applyLatestNotificationAction(callId))
        .catch(error=>{
          console.warn("[calls] Native call action recovery failed:",error&&error.message||error);
          if(isNetworkFailure(error)){clearPendingNotificationAction();say(NO_INTERNET_MESSAGE);}
          void pollIncomingCallState({force:true});
        });
    }else{
      void pollIncomingCallState({force:true});
    }
  }
  async function showIncomingCallRecord(row,options={}){
    const current=me(),client=db(),pending=pendingNotificationAction;
    const pendingMatches=!!(pending&&pending.kind==="call"&&String(pending.callId)===String(row&&row.id));
    const acceptedResume=!!(row&&row.status==="accepted"&&pendingMatches&&pending.action==="accept");
    if(!current||!client||!row||row.callee_id!==current.id||(row.status!=="ringing"&&!acceptedResume)||row.group_call_id)return null;
    if(activeCall){
      if(String(activeCall.id)===String(row.id))return activeCall;
      if(!options.force)return null;
      if(phase==="connected"||(pc&&pc.connectionState==="connected")){
        say("Another call is already connected on this device. End it before accepting a different call.");
        return null;
      }
      const keepPending=pendingNotificationAction;
      cleanupLocal();
      if(keepPending)setPendingNotificationAction(keepPending);
    }
    // Render the actual call UI before loading cosmetic caller profile details.
    const peer={id:row.caller_id,username:"contact",name:"Contact"};
    activeCall=Object.assign({},row,{direction:"incoming",peer});
    incomingOffer=null;phase="incoming";acceptRequested=false;
    void startIncomingRingtone();
    renderCallOverlay();
    startIncomingRingingAcknowledgement(row.id,client);
    runPendingNotificationAction();
    try{if(navigator.vibrate)navigator.vibrate([180,80,180]);}catch(_){}
    ringTimer=null;
    void client.from("aeroshell_profiles").select("id,username,display_name,avatar_data")
      .eq("id",row.caller_id).maybeSingle().then(({data,error})=>{
        if(error||!data||!activeCall||String(activeCall.id)!==String(row.id))return;
        activeCall.peer={id:data.id,username:data.username,name:data.display_name||data.username,avatarData:data.avatar_data||""};
        renderCallOverlay();
      }).catch(error=>console.warn("[calls] Caller profile lookup failed:",error&&error.message||error));
    return activeCall;
  }
  function mediaPermissionError(error,video){
    const name=String(error&&error.name||"");
    if(name==="NotReadableError"||name==="AbortError"){
      return new Error("Could not start the microphone audio source. Another app may be using the microphone, or Android could not open the audio input. Close other calling/recording apps, allow WhatsApp microphone access in system settings, and try again.");
    }
    if(name==="NotAllowedError"||name==="SecurityError"){
      return new Error("Microphone"+(video?" / camera":"")+" access was denied. Allow the permission for WhatsApp in browser or Android app settings, then try the call again.");
    }
    if(name==="NotFoundError"){
      return new Error("No available "+(video?"microphone or camera":"microphone")+" was found. Check the device and try again.");
    }
    if(name==="OverconstrainedError"){
      return new Error("This device rejected the requested microphone or camera settings. Try closing other media apps and start the call again.");
    }
    if(name==="NotSupportedError"){
      return new Error("Secure calling requires a current browser or the WhatsApp Android app, with microphone permission over HTTPS.");
    }
    return new Error(String(error&&error.message||"Could not start the microphone or camera."));
  }
  // Reuse processing constraints for every capture attempt. Falling back to
  // audio:true can drop echo cancellation on Android WebView.
  const CALL_MICROPHONE_CONSTRAINTS={echoCancellation:{ideal:true},noiseSuppression:{ideal:true},autoGainControl:{ideal:true}};
  const userMedia = async video => {
    if(!navigator.mediaDevices?.getUserMedia||typeof RTCPeerConnection==="undefined")throw new Error("This browser cannot make secure calls. Use an up-to-date browser over HTTPS.");
    const videoConstraints=video?{facingMode:{ideal:cameraFacingMode},width:{ideal:640,max:640},height:{ideal:480,max:480},frameRate:{ideal:20,max:24}}:false;
    try{
      return await navigator.mediaDevices.getUserMedia({
        audio:CALL_MICROPHONE_CONSTRAINTS,
        video:videoConstraints
      });
    }catch(error){
      const name=String(error&&error.name||"");
      if(!["NotReadableError","AbortError","OverconstrainedError"].includes(name))throw mediaPermissionError(error,video);
      // Android WebView can transiently fail while its audio input is being
      // released. Wait briefly, then retry with default capture constraints.
      await new Promise(resolve=>setTimeout(resolve,350));
      try{
        return await navigator.mediaDevices.getUserMedia({audio:CALL_MICROPHONE_CONSTRAINTS,video:video?videoConstraints:false});
      }catch(fallbackError){
        const fallbackName=String(fallbackError&&fallbackError.name||"");
        if(!["NotReadableError","AbortError","OverconstrainedError"].includes(fallbackName))throw mediaPermissionError(fallbackError,video);
        // A final delayed microphone-only retry avoids carrying camera/audio
        // enhancement requests into devices whose WebView stack is recovering.
        await new Promise(resolve=>setTimeout(resolve,650));
        try{
          if(video){
            return await navigator.mediaDevices.getUserMedia({audio:CALL_MICROPHONE_CONSTRAINTS,video:videoConstraints});
          }
          return await navigator.mediaDevices.getUserMedia({audio:CALL_MICROPHONE_CONSTRAINTS,video:false});
        }catch(lastError){
          const failed=lastError&&lastError.name?lastError:fallbackError&&fallbackError.name?fallbackError:error;
          throw mediaPermissionError(failed,video);
        }
      }
    }
  };
  function beginNativeCallAudioSession(){
    const nativeBridge=window.WhatsAppNativeAndroid;
    if(!nativeBridge||typeof nativeBridge.beginCallAudio!=="function")return true;
    try{
      const started=nativeBridge.beginCallAudio(speakerOn);
      if(started===false)throw new Error("Android could not prepare call audio routing. Update WhatsApp to the latest version, then try again.");
      return true;
    }catch(error){
      console.error("[calls] Native audio setup failed:",error&&error.message||error);
      throw error instanceof Error?error:new Error("Android could not prepare call audio routing. Update WhatsApp to the latest version, then try again.");
    }
  }
  function setNativeCallSpeaker(enabled){try{if(window.WhatsAppNativeAndroid&&window.WhatsAppNativeAndroid.setCallSpeaker)window.WhatsAppNativeAndroid.setCallSpeaker(!!enabled);}catch(_){}}
  function endNativeCallAudioSession(){try{if(window.WhatsAppNativeAndroid&&window.WhatsAppNativeAndroid.endCallAudio)window.WhatsAppNativeAndroid.endCallAudio();}catch(_){}}
  async function userMediaWithTimeout(video,ms=20000){
    let timedOut=false,timer=null;
    const request=userMedia(video).then(stream=>{if(timedOut){stream.getTracks().forEach(track=>track.stop());return null;}return stream;});
    const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{timedOut=true;reject(new Error("Microphone or camera permission took too long. Allow it in browser settings, then start the call again."));},ms);});
    try{const stream=await Promise.race([request,timeout]);if(!stream)throw new Error("The media permission request expired. Start the call again.");return stream;}
    finally{if(timer!==null)clearTimeout(timer);}
  }
  function withCallTimeout(promise,ms,message){
    let timer=null;
    const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(message)),ms);});
    return Promise.race([Promise.resolve(promise),timeout]).finally(()=>{if(timer!==null)clearTimeout(timer);});
  }
  const callPeer = call => call&&call.peer?call.peer:call;
  function callAvatarMarkup(peer,className="wa-call-avatar"){
    const photo=String(peer&&peer.avatarData||"").trim();
    const safePhoto=/^(?:data:image\/|https:\/\/)/i.test(photo)?photo:"";
    const displayName=String(peer&&(peer.name||peer.username)||"Contact");
    const fallback=String(peer&&peer.avatar||displayName.slice(0,2).toUpperCase());
    return "<div class='"+className+"'>"+(safePhoto?"<img src='"+esc(safePhoto)+"' alt=''>":esc(fallback))+"</div>";
  }
  function clearTimers(){
    if(ringTimer!==null)clearTimeout(ringTimer);
    if(callTimer!==null)clearInterval(callTimer);
    if(callSetupTimer!==null)clearTimeout(callSetupTimer);
    if(callPushReminderTimer!==null)clearInterval(callPushReminderTimer);
    if(outgoingReachabilityTimer!==null)clearInterval(outgoingReachabilityTimer);
    if(incomingRingingAckTimer!==null)clearInterval(incomingRingingAckTimer);
    if(iceDisconnectTimer!==null)clearTimeout(iceDisconnectTimer);
    if(callSignalPollTimer!==null)clearInterval(callSignalPollTimer);
    callSignalPollTimer=null;callSignalPollGeneration++;callSignalPollBusy=false;
    ringTimer=null;callTimer=null;callSetupTimer=null;callPushReminderTimer=null;outgoingReachabilityTimer=null;outgoingReachabilityBusy=false;incomingRingingAckTimer=null;incomingRingingAckBusy=false;iceDisconnectTimer=null;
  }
  function startCallPushReminders(callId,client){
    if(callPushReminderTimer!==null)clearInterval(callPushReminderTimer);
    const expectedId=String(callId);
    let requestRunning=false;
    callPushReminderTimer=setInterval(async()=>{
      const call=activeCall;
      if(!call||call.direction!=="outgoing"||String(call.id)!==expectedId||call.status!=="ringing"||phase==="connected"||phase==="connecting"||phase==="idle"){
        if(callPushReminderTimer!==null)clearInterval(callPushReminderTimer);
        callPushReminderTimer=null;
        return;
      }
      if(requestRunning)return;
      requestRunning=true;
      try{
        const {data,error}=await client.functions.invoke("whatsapp-push",{body:{action:"notify-call",callId:expectedId}});
        if(error)console.warn("Repeated call alert could not be sent:",error.message||error);
        if(data&&(data.reason==="call-not-active"||(Number(data.sent||0)===0&&Number(data.failed||0)===0&&Number(data.stale||0)===0&&!data.reason))){
          if(callPushReminderTimer!==null)clearInterval(callPushReminderTimer);
          callPushReminderTimer=null;
        }
      }catch(error){console.warn("Repeated call alert request failed:",error&&error.message||error);}
      finally{requestRunning=false;}
    },12000);
  }
  function cleanupLocal() {
    clearTimers();
    disconnectCallOutputGraph();
    acceptRequested=false;
    clearPendingNotificationAction();
    stopIncomingRingtone();
    if(pc){try{pc.ontrack=null;pc.onicecandidate=null;pc.onconnectionstatechange=null;pc.close();}catch(_){}}
    pc=null;
    endNativeCallAudioSession();
    if(localStream)localStream.getTracks().forEach(t=>{try{t.stop();}catch(_){}});
    localStream=null;
    if(remoteStream)remoteStream.getTracks().forEach(t=>{try{t.stop();}catch(_){}});
    remoteStream=null;
    activeCall=null;incomingOffer=null;phase="idle";busy=false;muted=false;cameraOff=false;speakerOn=false;callMinimized=false;cameraFacingMode="user";cameraSwitchBusy=false;elapsed=0;callStart=0;callConnectedAt="";callConnectedId="";callConnectedPromise=null;
    pendingSignals.clear();seenSignals.clear();
    directFallbackAttempted=false;directFallbackLocalStarted=false;directFallbackBusy=false;directFallbackRequested=false;directFallbackRequestSent=false;directFallbackRemoteReady=false;pendingDirectCandidates=[];
    root().innerHTML="";
    try{if(window.WhatsAppNativeAndroid&&typeof window.WhatsAppNativeAndroid.finishIncomingCallUi==="function")window.WhatsAppNativeAndroid.finishIncomingCallUi();}catch(_){}
  }
  function formatTime(total){const seconds=Math.max(0,Math.floor(total));return String(Math.floor(seconds/60)).padStart(2,"0")+":"+String(seconds%60).padStart(2,"0");}
  function disconnectCallOutputGraph(){
    const audio=$("#wa-call-remote-audio");
    if(audio){try{audio.pause();audio.srcObject=null;}catch(_){}}
  }
  function updateCallOutputGain(){
    const audio=$("#wa-call-remote-audio");
    if(audio)audio.volume=speakerOn?0.86:0.68;
  }
  async function attachRemoteCallAudio(element,stream){
    if(!element||!stream)return;
    if(element.srcObject!==stream)element.srcObject=stream;
    element.muted=false;
    element.volume=speakerOn?0.86:0.68;
    try{await element.play();}
    catch(error){console.warn("[calls] Remote audio playback is waiting for device audio focus:",error&&error.message||error);}
  }
  function renderCallOverlay(notice) {
    const host=root();
    if(!activeCall){host.innerHTML="";return;}
    const peer=callPeer(activeCall)||{};
    const waitingForOffer=phase==="incoming"&&acceptRequested;
    const incoming=phase==="incoming"&&!acceptRequested, video=activeCall.media_type==="video";
    const status=notice||(waitingForOffer?"Connecting…":incoming?"Incoming "+(video?"video":"voice")+" call":(activeCall.direction==="outgoing"&&(phase==="outgoing"||phase==="preparing"))?(activeCall.peerRinging?"Ringing…":"Calling…"):phase==="connecting"?"Connecting…":phase==="connected"?formatTime(elapsed):"Preparing call…");
    const statusKind=phase==="connected"?"is-connected":phase==="connecting"?"is-connecting":(phase==="outgoing"||phase==="preparing")?(activeCall.direction==="outgoing"?(activeCall.peerRinging?"is-ringing":"is-calling"):"is-connecting"):phase==="incoming"?"is-incoming":"is-preparing";
    if(callMinimized&&!incoming){
      host.innerHTML="<section class='wa-call-mini' aria-label='Ongoing call'><div class='wa-call-mini-person'>"+callAvatarMarkup(peer,"wa-call-mini-avatar")+"<span class='wa-call-mini-copy'><strong>"+esc(peer.name||peer.username||"Contact")+"</strong><small class='wa-call-mini-time'>"+esc(phase==="connected"?formatTime(elapsed):status)+"</small></span></div><button class='wa-call-mini-restore' type='button' data-wa-call='restore' aria-label='Return to call'>Open call</button><button class='wa-call-mini-end' type='button' data-wa-call='end' aria-label='End call'>End</button><audio id='wa-call-remote-audio' class='wa-call-persistent-audio' autoplay playsinline></audio></section>";
      const minimizedAudio=$("#wa-call-remote-audio");
      if(remoteStream&&minimizedAudio)void attachRemoteCallAudio(minimizedAudio,remoteStream);
      return;
    }
    if(incoming){
      const waiting=!incomingOffer;
      if(!activeCall.notificationShown){activeCall.notificationShown=true;void notifyIncomingCall(activeCall,peer);}
      host.innerHTML="<section class='wa-incoming-call-banner' role='alert' aria-label='Incoming "+(video?"video":"voice")+" call'><span class='wa-incoming-call-avatar'>"+esc(peer.avatar||String(peer.name||peer.username||"U").slice(0,2).toUpperCase())+"</span><span class='wa-incoming-call-copy'><strong>"+esc(peer.name||peer.username||"Contact")+"</strong><small>"+(video?"Incoming video call":"Incoming voice call")+(waiting?" · waiting for caller connection":"")+"</small></span><button class='wa-incoming-decline' type='button' data-wa-call='decline' aria-label='Decline call'>Decline</button><button class='wa-incoming-accept' type='button' data-wa-call='accept' aria-label='Accept call'>Accept</button></section>";
      return;
    }
    host.innerHTML="<div class='wa-call-backdrop wa-call-fullscreen'><section class='wa-call-window "+(video?"video-call":"audio-call")+"' role='dialog' aria-modal='true' aria-label='"+(video?"Video call":"Voice call")+"'>"+
      "<header class='wa-call-header "+(video?"video-call-header":"audio-call-header")+"'>"+(video?"<div class='wa-call-title'><span class='wa-call-status-dot "+statusKind+"'></span><div><strong>"+esc(peer.name||peer.username||"Contact")+"</strong><small class='wa-call-status-indicator "+statusKind+"'><span class='wa-call-status-indicator-dot'></span><span class='wa-call-status-text'>"+esc(status)+"</span></small></div></div>":"")+"<div class='wa-call-header-actions'><button class='wa-call-minimize' type='button' data-wa-call='minimize' aria-label='Minimize call' title='Minimize call'>−</button></div></header>"+
      (video?"<div class='wa-call-stage'><video class='wa-call-remote-video' id='wa-call-remote-video' autoplay muted playsinline></video><div class='wa-call-video-placeholder' id='wa-call-video-placeholder'>"+callAvatarMarkup(peer)+"<strong>"+esc(peer.name||peer.username||"Contact")+"</strong><span>"+esc(phase==="incoming"?"Incoming video call":phase==="connected"?"Waiting for video…":"Waiting for video…")+"</span></div><video class='wa-call-local-video' id='wa-call-local-video' autoplay muted playsinline></video></div>":
      "<div class='wa-call-audio-stage'><h2>"+esc(peer.name||peer.username||"Contact")+"</h2>"+callAvatarMarkup(peer)+"<p class='wa-call-status-indicator "+statusKind+"'><span class='wa-call-status-indicator-dot'></span><span class='wa-call-status-text'>"+esc(status)+"</span></p></div>")+
      "<audio id='wa-call-remote-audio' class='wa-call-persistent-audio' autoplay playsinline></audio>"+
      "<div class='wa-call-security'><span>" + bridge.icon("lock") + "</span> "+(directFallbackAttempted?"WebRTC media · Encrypted direct fallback (network address may be visible)":"WebRTC media · TURN relay connection")+"</div>"+
      "<div class='wa-call-controls'>"+
      (waitingForOffer?"<button class='wa-call-control decline' type='button' data-wa-call='decline' aria-label='Cancel call acceptance'>" + bridge.icon("phone") + "<span>Cancel</span></button>":
      incoming?"<button class='wa-call-control decline' type='button' data-wa-call='decline' aria-label='Decline call'>" + bridge.icon("phone") + "<span>Decline</span></button><button class='wa-call-control accept' type='button' data-wa-call='accept' aria-label='Accept call'>"+(video?bridge.icon("video"):bridge.icon("phone"))+"<span>Accept</span></button>":
      (phase==="connected"||phase==="connecting"||phase==="outgoing"||phase==="preparing"?
      "<button class='wa-call-control "+(muted?"active":"")+"' type='button' data-wa-call='mute' aria-pressed='"+(muted?"true":"false")+"' aria-label='"+(muted?"Unmute microphone":"Mute microphone")+"'>"+bridge.icon(muted?"mute":"mic")+"<span>"+(muted?"Unmute":"Mute")+"</span></button>"+
      (video?"<button class='wa-call-control "+(cameraOff?"active":"")+"' type='button' data-wa-call='camera' aria-label='Toggle camera'>"+bridge.icon("video")+"<span>"+(cameraOff?"Camera on":"Camera off")+"</span></button><button class='wa-call-control wa-call-switch-camera' type='button' data-wa-call='switch-camera' aria-label='Switch camera' title='Switch front/back camera'><span aria-hidden='true'>⇄</span><span>Flip</span></button><button class='wa-call-control "+(speakerOn?"active":"")+"' type='button' data-wa-call='speaker' aria-pressed='"+(speakerOn?"true":"false")+"' aria-label='"+(speakerOn?"Turn speaker off":"Turn speaker on")+"'>"+bridge.icon("volume")+"<span>Speaker</span></button>":"<button class='wa-call-control "+(speakerOn?"active":"")+"' type='button' data-wa-call='speaker' aria-pressed='"+(speakerOn?"true":"false")+"' aria-label='"+(speakerOn?"Turn speaker off":"Turn speaker on")+"'>"+bridge.icon("volume")+"<span>Speaker</span></button>")+
      "<button class='wa-call-control decline' type='button' data-wa-call='end' aria-label='End call'>" + bridge.icon("phone") + "<span>End call</span></button>":""))+
      "</div><p class='wa-call-footnote'>Calls connect only when both people are online and have allowed microphone/camera access.</p></section></div>";
    const remoteVideo=$("#wa-call-remote-video"),localVideo=$("#wa-call-local-video"),remoteAudio=$("#wa-call-remote-audio");
    if(remoteStream){
      if(remoteVideo){remoteVideo.srcObject=remoteStream;remoteVideo.muted=true;void remoteVideo.play().catch(()=>{});}
      if(remoteAudio)void attachRemoteCallAudio(remoteAudio,remoteStream);
    }
    if(localVideo&&localStream){localVideo.srcObject=localStream;void localVideo.play().catch(()=>{});updateCameraSwitchButton();}
    const placeholder=$("#wa-call-video-placeholder");
    if(placeholder&&remoteStream&&remoteStream.getVideoTracks().some(t=>t.readyState==="live"))placeholder.style.display="none";
  }
  function stopIncomingRingingAcknowledgement(){
    if(incomingRingingAckTimer!==null)clearInterval(incomingRingingAckTimer);
    incomingRingingAckTimer=null;
  }
  async function sendIncomingRingingAcknowledgement(callId,client){
    if(incomingRingingAckBusy||!client||!activeCall||String(activeCall.id)!==String(callId)||activeCall.direction!=="incoming"||phase!=="incoming"||acceptRequested)return;
    incomingRingingAckBusy=true;
    try{
      const result=await withCallTimeout(
        client.functions.invoke("whatsapp-push",{body:{action:"confirm-call-ringing",callId:String(callId)}}),
        4000,
        "Incoming call display acknowledgement timed out."
      );
      if(result.error)throw result.error;
    }catch(error){console.debug("[calls] Incoming ringing confirmation could not be sent:",error&&error.message||error);}
    finally{incomingRingingAckBusy=false;}
  }
  function startIncomingRingingAcknowledgement(callId,client){
    stopIncomingRingingAcknowledgement();
    const expectedId=String(callId);
    const tick=()=>{
      if(!activeCall||String(activeCall.id)!==expectedId||activeCall.direction!=="incoming"||phase!=="incoming"||acceptRequested){stopIncomingRingingAcknowledgement();return;}
      void sendIncomingRingingAcknowledgement(expectedId,client);
    };
    void tick();
    incomingRingingAckTimer=setInterval(tick,10000);
  }
  function setPhase(next,notice){phase=next;if(next!=="incoming")stopIncomingRingingAcknowledgement();renderCallOverlay(notice);}
  function syncOutgoingRingingStatus(){
    if(!activeCall||activeCall.direction!=="outgoing"||!activeCall.offerSent||!(phase==="preparing"||phase==="outgoing")||outgoingReachabilityBusy)return;
    const expectedId=String(activeCall.id),client=db();
    if(!client)return;
    outgoingReachabilityBusy=true;
    void withCallTimeout(
      client.functions.invoke("whatsapp-push",{body:{action:"call-reachability",callId:expectedId}}),
      4500,
      "Recipient ringing check timed out."
    ).then(result=>{
      if(result.error)throw result.error;
      const ringing=!!(result.data&&result.data.ringing);
      if(activeCall&&String(activeCall.id)===expectedId&&(phase==="preparing"||phase==="outgoing")&&activeCall.peerRinging!==ringing){
        activeCall.peerRinging=ringing;renderCallOverlay();
      }
    }).catch(()=>{
      if(activeCall&&String(activeCall.id)===expectedId&&(phase==="preparing"||phase==="outgoing")&&activeCall.peerRinging){
        activeCall.peerRinging=false;renderCallOverlay();
      }
    }).finally(()=>{outgoingReachabilityBusy=false;});
  }
  function startOutgoingReachabilityPolling(callId){
    if(outgoingReachabilityTimer!==null)clearInterval(outgoingReachabilityTimer);
    const expectedId=String(callId);
    void syncOutgoingRingingStatus();
    outgoingReachabilityTimer=setInterval(()=>{
      if(!activeCall||String(activeCall.id)!==expectedId||phase==="connected"||phase==="connecting"||phase==="idle"){
        if(outgoingReachabilityTimer!==null)clearInterval(outgoingReachabilityTimer);
        outgoingReachabilityTimer=null;return;
      }
      void syncOutgoingRingingStatus();
    },2500);
  }
  function updateConnectedDuration(){
    const text=formatTime(elapsed),host=root();
    const header=host.querySelector(".wa-call-title .wa-call-status-text");
    if(header&&phase==="connected")header.textContent=text;
    const stage=host.querySelector(".wa-call-audio-stage .wa-call-status-text");
    if(stage&&phase==="connected")stage.textContent=text;
    const mini=host.querySelector(".wa-call-mini-time");
    if(mini&&phase==="connected")mini.textContent=text;
  }
  function updateMuteButton(){
    const button=root().querySelector("[data-wa-call='mute']");
    if(!button)return;
    button.classList.toggle("active",muted);
    button.setAttribute("aria-pressed",muted?"true":"false");
    button.setAttribute("aria-label",muted?"Unmute microphone":"Mute microphone");
    button.innerHTML=(muted?bridge.icon("mute"):bridge.icon("mic"))+"<span>"+(muted?"Unmute":"Mute")+"</span>";
  }
  function updateCameraButton(){
    const button=root().querySelector("[data-wa-call='camera']");
    if(!button)return;
    button.classList.toggle("active",cameraOff);
    button.innerHTML=(cameraOff?bridge.icon("camera"):bridge.icon("video"))+"<span>"+(cameraOff?"Camera on":"Camera off")+"</span>";
  }
  function updateCameraSwitchButton(){
    const button=root().querySelector("[data-wa-call='switch-camera']");
    if(!button)return;
    button.disabled=cameraSwitchBusy||!localStream||!localStream.getVideoTracks().length;
    button.setAttribute("aria-label",cameraFacingMode==="user"?"Switch to back camera":"Switch to front camera");
    button.title=cameraFacingMode==="user"?"Switch to back camera":"Switch to front camera";
  }
  function updateSpeakerButton(){
    const button=root().querySelector("[data-wa-call='speaker']");
    if(!button)return;
    button.classList.toggle("active",speakerOn);
    button.setAttribute("aria-pressed",speakerOn?"true":"false");
    button.setAttribute("aria-label",speakerOn?"Turn speaker off":"Turn speaker on");
    button.innerHTML=bridge.icon("volume")+"<span>Speaker</span>";
  }
  function toggleSpeaker(){
    speakerOn=!speakerOn;
    setNativeCallSpeaker(speakerOn);
    updateCallOutputGain();
    updateSpeakerButton();
  }
  function minimizeCall(){
    if(!activeCall||phase==="incoming")return;
    callMinimized=true;
    renderCallOverlay();
  }
  function restoreCall(){
    if(!activeCall)return;
    callMinimized=false;
    renderCallOverlay();
  }
  async function relayServers(callId){
    const client=db();if(!client)throw new Error("Supabase is not connected.");
    const {data,error}=await client.functions.invoke("master-chat-turn-credentials",{body:{callId}});
    if(error){
      const context=error.context;let body={};
      if(context instanceof Response){try{body=await context.clone().json();}catch(_){}}
      if(body.error==="private_relay_not_configured")throw new Error("Secure calling is not configured yet. Complete the TURN relay steps in README.md.");
      if(body.error==="rate_limited")throw new Error("Too many relay requests. Wait one minute and try again.");
      if(body.error==="call_expired"||body.error==="call_not_active"||body.error==="call_not_found_or_forbidden")throw new Error("This call expired. Start a new call.");
      throw new Error("The secure calling relay did not respond. Check the Metered TURN secrets in Supabase.");
    }
    const servers=Array.isArray(data?.iceServers)?data.iceServers:[];
    const allowed=servers.flatMap(server=>{
      const values=Array.isArray(server.urls)?server.urls:[server.urls];
      const urls=values.filter(url=>typeof url==="string"&&/^turns?:[a-z0-9.-]+\.relay\.metered\.ca:\d+(?:\?transport=(?:tcp|udp))?$/i.test(url.trim()));
      if(!urls.length||typeof server.username!=="string"||!server.username||typeof server.credential!=="string"||!server.credential)return[];
      return[{urls:urls.length===1?urls[0]:urls,username:server.username,credential:server.credential}];
    });
    if(!allowed.length)throw new Error("The relay returned no valid TURN credentials. Check METERED_TURN_DOMAIN and METERED_TURN_API_KEY.");
    return allowed;
  }
  async function sendSignal(call,kind,payload) {
    const client=db(),current=me();if(!client||!current)throw new Error("Sign in before calling.");
    const peer=call.caller_id===current.id?call.callee_id:call.caller_id;
    const {error}=await client.from("aeroshell_call_signals").insert({call_id:call.id,from_user_id:current.id,to_user_id:peer,kind,payload});
    if(error)throw new Error("Call setup signal was rejected by the server ("+String(error.code||"unknown")+"): "+String(error.message||"permission or call-state check failed").slice(0,180));
  }
  async function flushCandidates() {
    if(!pc||!pc.remoteDescription)return;
    const queue=pendingSignals.get(activeCall.id)||[];
    for(const item of queue.filter(s=>s.kind==="ice")){
      const candidate=item.payload&&item.payload.candidate;
      if(candidate&&typeof candidate.candidate==="string")try{await pc.addIceCandidate(new RTCIceCandidate(candidate));}catch(_){}
    }
    pendingSignals.delete(activeCall.id);
  }
  async function flushDirectFallbackCandidates(){
    if(!pc||!directFallbackRemoteReady||!pendingDirectCandidates.length)return;
    const queued=pendingDirectCandidates.splice(0);
    for(const candidate of queued){
      try{await pc.addIceCandidate(new RTCIceCandidate(candidate));}
      catch(error){console.warn("[calls] A direct-fallback ICE candidate was rejected:",error&&error.message||error);}
    }
  }
  function armDirectFallbackTimeout(callId){
    if(callSetupTimer!==null)clearTimeout(callSetupTimer);
    callSetupTimer=setTimeout(()=>{
      if(activeCall&&String(activeCall.id)===String(callId)&&phase!=="connected"){
        void endCall("The relay and direct connection could not establish a call. Check the network, then try again.");
      }
    },CALL_RECONNECT_GRACE_MS);
  }
  function armInitialRelayFallback(callId,connection){
    if(callSetupTimer!==null)clearTimeout(callSetupTimer);
    callSetupTimer=setTimeout(()=>{
      if(!activeCall||String(activeCall.id)!==String(callId)||pc!==connection||phase==="connected"||directFallbackAttempted)return;
      const iceState=String(connection.iceConnectionState||"");
      if(iceState==="connected"||iceState==="completed"||connection.connectionState==="connected")return;
      if(activeCall.direction==="outgoing")void startDirectFallbackFromCaller();
      else requestDirectFallback();
    },10000);
  }
  function triggerIceFallback(callId,connection){
    if(!activeCall||String(activeCall.id)!==String(callId)||pc!==connection)return;
    const iceState=String(connection.iceConnectionState||"");
    if(iceState==="connected"||iceState==="completed"||connection.connectionState==="connected")return;
    if(directFallbackAttempted||directFallbackBusy||directFallbackRequestSent||directFallbackLocalStarted)return;
    if(activeCall.direction==="outgoing")void startDirectFallbackFromCaller();
    else requestDirectFallback();
  }
  function waitForSignalingStableForFallback(connection,callId,timeoutMs=5000){
    if(!connection)return Promise.reject(new Error("The call connection is not available."));
    if(connection.signalingState==="stable")return Promise.resolve();
    return new Promise((resolve,reject)=>{
      let timer=null,finished=false;
      const finish=error=>{
        if(finished)return;
        finished=true;
        if(timer!==null)clearTimeout(timer);
        try{connection.removeEventListener("signalingstatechange",check);}catch(_){}
        if(error)reject(error);else resolve();
      };
      const check=()=>{
        if(!activeCall||String(activeCall.id)!==String(callId)){finish(new Error("The call ended before the direct retry could start."));return;}
        if(connection.signalingState==="stable"){finish();return;}
        if(connection.signalingState==="closed"){finish(new Error("The call connection closed during direct retry."));}
      };
      connection.addEventListener("signalingstatechange",check);
      timer=setTimeout(()=>finish(new Error("The call negotiation did not become stable in time.")),timeoutMs);
      check();
    });
  }
  function requestDirectFallback(){
    if(!activeCall||activeCall.direction!=="incoming"||directFallbackRequestSent||directFallbackLocalStarted)return;
    const call=activeCall;
    directFallbackAttempted=true;
    directFallbackRequestSent=true;
    setPhase("connecting","The TURN relay is unavailable. Requesting an encrypted direct fallback. Your network address may be visible to this contact…");
    armDirectFallbackTimeout(call.id);
    void sendSignal(call,"fallback-request",{}).catch(error=>{
      console.warn("[calls] Could not request direct fallback:",error&&error.message||error);
      void endCall("The relay failed and the other phone could not be asked to try a direct connection.");
    });
  }
  async function startDirectFallbackFromCaller(){
    if(!activeCall||activeCall.direction!=="outgoing"||!pc||directFallbackLocalStarted||directFallbackBusy)return;
    const call=activeCall,connection=pc;
    directFallbackAttempted=true;
    directFallbackRequested=true;
    directFallbackBusy=true;
    setPhase("connecting","The TURN relay failed. Recovering the call negotiation and trying an encrypted direct connection; your network address may be visible to this contact…");
    armDirectFallbackTimeout(call.id);
    try{
      // A fallback-request can reach the caller before its original relay
      // answer. In that case the peer is still in have-local-offer and
      // createOffer() cannot install a second offer. Roll back only that
      // abandoned local offer, then restart ICE with several STUN routes.
      if(connection.signalingState==="have-local-offer"||connection.signalingState==="have-local-pranswer"){
        await withCallTimeout(
          connection.setLocalDescription({type:"rollback"}),
          6000,
          "The pending relay offer could not be reset for a direct retry."
        );
      }
      if(connection.signalingState!=="stable"){
        await withCallTimeout(
          waitForSignalingStableForFallback(connection,call.id,6000),
          6500,
          "The call negotiation did not settle before the direct retry."
        );
      }
      if(!activeCall||activeCall.id!==call.id||pc!==connection)return;
      if(connection.signalingState!=="stable")throw new Error("The WebRTC signaling state is still "+String(connection.signalingState||"unknown")+".");
      configureDirectFallback(connection);
      directFallbackLocalStarted=true;
      directFallbackRemoteReady=false;
      pendingDirectCandidates=[];
      if(typeof connection.restartIce==="function")connection.restartIce();
      const offer=await withCallTimeout(connection.createOffer({iceRestart:true}),12000,"The direct ICE-restart offer could not be created.");
      await withCallTimeout(connection.setLocalDescription(offer),10000,"The direct ICE-restart offer could not be installed.");
      if(!activeCall||activeCall.id!==call.id||pc!==connection)return;
      await withCallTimeout(sendSignal(call,"fallback-offer",{type:"offer",sdp:connection.localDescription.sdp}),12000,"The direct ICE-restart offer could not be delivered to the other phone.");
      setPhase("connecting","Trying an encrypted direct connection. Your network address may be visible to this contact…");
    }catch(error){
      const detail=String(error&&error.message||"Unknown WebRTC negotiation error").slice(0,220);
      console.warn("[calls] Direct fallback negotiation failed:",error&&error.name||"Error",detail);
      if(activeCall&&activeCall.id===call.id){
        void endCall("The TURN relay did not connect. WhatsApp tried a direct retry, but negotiation stopped: "+detail+" Try another network if this keeps happening.");
      }
    }finally{directFallbackBusy=false;}
  }
  async function acceptDirectFallbackOffer(signal){
    if(!activeCall||activeCall.direction!=="incoming"||!pc||directFallbackLocalStarted)return;
    const call=activeCall,connection=pc,sdp=signal.payload&&signal.payload.sdp;
    if(typeof sdp!=="string"||!sdp)return;
    directFallbackAttempted=true;
    directFallbackLocalStarted=true;
    directFallbackRemoteReady=false;
    directFallbackBusy=true;
    setPhase("connecting","The TURN relay failed. Switching to an encrypted direct connection; your network address may be visible to this contact…");
    armDirectFallbackTimeout(call.id);
    try{
      configureDirectFallback(connection);
      await withCallTimeout(connection.setRemoteDescription({type:"offer",sdp}),10000,"The direct connection offer from the caller timed out.");
      directFallbackRemoteReady=true;
      await flushDirectFallbackCandidates();
      const answer=await withCallTimeout(connection.createAnswer(),10000,"The direct connection answer could not be created.");
      await withCallTimeout(connection.setLocalDescription(answer),8000,"The direct connection answer timed out.");
      if(!activeCall||activeCall.id!==call.id||pc!==connection)return;
      await withCallTimeout(sendSignal(call,"fallback-answer",{type:"answer",sdp:connection.localDescription.sdp}),10000,"The direct connection answer could not be delivered.");
      setPhase("connecting","Connecting through the encrypted direct fallback. Your network address may be visible to this contact…");
    }catch(error){
      console.warn("[calls] Could not accept the direct fallback:",error&&error.message||error);
      if(activeCall&&activeCall.id===call.id)void endCall("The TURN relay failed and the direct connection retry could not be completed. Try again on a different network.");
    }finally{directFallbackBusy=false;}
  }
  function markCallConnectedOnServer(callId){
    const current=me(),client=db(),expectedId=String(callId||"");
    if(!expectedId||expectedId.startsWith("pending-")||!current||!client)return Promise.resolve(false);
    const connectedAt=callConnectedAt||(callStart?new Date(callStart).toISOString():new Date().toISOString());
    callConnectedAt=connectedAt;
    if(callConnectedId===expectedId&&callConnectedPromise)return callConnectedPromise;
    callConnectedId=expectedId;
    callConnectedPromise=(async()=>{
      const result=await withCallTimeout(
        client.functions.invoke("whatsapp-push",{body:{action:"mark-call-connected",callId:expectedId,connectedAt}}),
        8000,
        "The server did not save the call connection time."
      );
      if(result.error)throw result.error;
      if(!result.data||!result.data.ok)throw new Error(result.data&&result.data.reason||"The server did not confirm that the call connected.");
      if(activeCall&&String(activeCall.id)===expectedId)callConnectedAt=result.data.connectedAt||connectedAt;
      return true;
    })().catch(error=>{
      console.warn("[calls] Server connection timestamp could not be saved yet:",error&&error.message||error);
      return false;
    });
    return callConnectedPromise;
  }

  function makePeer(call,servers) {
    const client=db(),current=me(),peer=call.caller_id===current.id?call.callee_id:call.caller_id;
    const connection=new RTCPeerConnection({iceServers:servers,iceTransportPolicy:"relay",iceCandidatePoolSize:1});
    pc=connection;
    startCallSignalPolling(call.id);
    remoteStream=new MediaStream();
    connection.ontrack=event=>{
      const streams=event.streams&&event.streams[0];
      if(streams){remoteStream=streams;renderCallOverlay();}
      else {remoteStream.addTrack(event.track);renderCallOverlay();}
    };
    connection.onicecandidate=event=>{
      if(!event.candidate||!activeCall||!client)return;
      const kind=directFallbackLocalStarted?"fallback-ice":"ice";
      void client.from("aeroshell_call_signals").insert({call_id:call.id,from_user_id:current.id,to_user_id:peer,kind,payload:{candidate:event.candidate.toJSON()}})
        .then(({error})=>{if(error&&activeCall&&activeCall.id===call.id)say("A network candidate could not be delivered. Check the internet connection.");});
    };
    connection.oniceconnectionstatechange=()=>{
      if(pc!==connection||!activeCall)return;
      const iceState=connection.iceConnectionState;
      if(iceState==="connected"||iceState==="completed"){
        if(iceDisconnectTimer!==null)clearTimeout(iceDisconnectTimer);
        iceDisconnectTimer=null;
        return;
      }
      if(iceState==="failed"){
        if(iceDisconnectTimer!==null)clearTimeout(iceDisconnectTimer);
        iceDisconnectTimer=setTimeout(()=>{
          iceDisconnectTimer=null;
          if(pc===connection&&activeCall&&String(activeCall.id)===String(call.id)&&
             !["connected","completed"].includes(connection.iceConnectionState)){
            void endCall("The call connection could not recover. Check your internet and try again.");
          }
        },CALL_RECONNECT_GRACE_MS);
        triggerIceFallback(call.id,connection);
        return;
      }
      if(iceState==="disconnected"&&iceDisconnectTimer===null){
        iceDisconnectTimer=setTimeout(()=>{
          iceDisconnectTimer=null;
          if(pc!==connection||!activeCall||String(activeCall.id)!==String(call.id)||
             connection.iceConnectionState!=="disconnected")return;
          if(directFallbackAttempted){
            iceDisconnectTimer=setTimeout(()=>{
              iceDisconnectTimer=null;
              if(pc===connection&&activeCall&&String(activeCall.id)===String(call.id)&&
                 connection.iceConnectionState==="disconnected"){
                void endCall("The call connection could not recover. Check your internet and try again.");
              }
            },CALL_RECONNECT_GRACE_MS);
          }else triggerIceFallback(call.id,connection);
        },3500);
      }
    };
    connection.onconnectionstatechange=()=>{
      if(pc!==connection||!activeCall)return;
      if(connection.connectionState==="connected"){
        if(callSetupTimer!==null)clearTimeout(callSetupTimer);callSetupTimer=null;
        if(iceDisconnectTimer!==null)clearTimeout(iceDisconnectTimer);iceDisconnectTimer=null;
        if(ringTimer!==null)clearTimeout(ringTimer);ringTimer=null;
        if(!callStart)callStart=Date.now();
        if(!callConnectedAt)callConnectedAt=new Date(callStart).toISOString();
        void markCallConnectedOnServer(activeCall.id);
        setPhase("connected");
        if(callTimer!==null)clearInterval(callTimer);
        callTimer=setInterval(()=>{if(phase==="connected"){elapsed=Math.floor((Date.now()-callStart)/1000);updateConnectedDuration();}},1000);
      }else if(connection.connectionState==="failed"||connection.connectionState==="disconnected"){
        setPhase("connecting",directFallbackAttempted?"The encrypted direct connection is reconnecting…":"The TURN relay is reconnecting…");
        if(connection.connectionState==="disconnected"&&iceDisconnectTimer===null){
          iceDisconnectTimer=setTimeout(()=>{
            iceDisconnectTimer=null;
            if(pc===connection&&activeCall&&String(activeCall.id)===String(call.id)&&connection.connectionState==="disconnected"){
              void endCall("The call connection could not recover. Check your internet and try again.");
            }
          },CALL_RECONNECT_GRACE_MS);
        }
        if(connection.connectionState==="failed"){
          if(directFallbackLocalStarted){
            if(!directFallbackBusy&&iceDisconnectTimer===null){
              iceDisconnectTimer=setTimeout(()=>{
                iceDisconnectTimer=null;
                if(pc===connection&&activeCall&&String(activeCall.id)===String(call.id)&&connection.connectionState==="failed"){
                  void endCall("The TURN relay and encrypted direct fallback both failed. Try again on a different network.");
                }
              },CALL_RECONNECT_GRACE_MS);
            }
          }else if(activeCall.direction==="outgoing"){
            void startDirectFallbackFromCaller();
          }else{
            requestDirectFallback();
          }
        }
      }
    };
    if(localStream)localStream.getTracks().forEach(track=>{
      const sender=connection.addTrack(track,localStream);
      if(track.kind==="video"){
        try{
          const parameters=sender.getParameters();
          if(parameters.encodings&&parameters.encodings.length){
            parameters.encodings[0].maxBitrate=450000;
            parameters.encodings[0].maxFramerate=20;
            void sender.setParameters(parameters).catch(()=>{});
          }
        }catch(_){}
      }
    });
    return connection;
  }
  async function startCall(person,mediaType) {
    const current=me(),client=db();
    if(!current||!current.isSupabase)return say("Sign in with a Supabase account before calling.");
    if(navigator.onLine===false)return say(NO_INTERNET_MESSAGE);
    if(!client)return say("Supabase is not connected.");
    if(busy||activeCall)return say("Finish the current call before starting another.");
    if(!person||!person.id||person.id===current.id)return say("Choose a valid contact.");
    if(person.type==="group"||person.groupId)return say("Group calls are not included in this one-to-one calling build yet.");
    busy=true;
    activeCall={id:"pending-"+Date.now(),caller_id:current.id,callee_id:person.id,media_type:mediaType,direction:"outgoing",peer:person};
    setPhase("preparing","Checking microphone"+(mediaType==="video"?" and camera":"")+" before alerting the other phone…");
    const pendingId=activeCall.id;
    let newId="";
    try{
      // Android WebView needs communication audio routing prepared before
      // WebRTC opens its microphone. The native bridge reports setup failures
      // instead of silently swallowing them.
      beginNativeCallAudioSession();
      // Capture before creating a server call or notifying the other phone, so
      // a local microphone failure does not produce a brief incoming ring.
      const grantedStream=await userMediaWithTimeout(mediaType==="video",20000);
      if(!activeCall||activeCall.id!==pendingId){
        grantedStream.getTracks().forEach(track=>track.stop());
        return;
      }
      localStream=grantedStream;
      const initialFacing=localStream.getVideoTracks()[0]?.getSettings?.().facingMode;
      cameraFacingMode=initialFacing==="environment"?"environment":"user";

      const {data,error}=await client.from("aeroshell_calls")
        .insert({caller_id:current.id,callee_id:person.id,media_type:mediaType})
        .select("id,caller_id,callee_id,status,created_at,updated_at,media_type,group_call_id").single();
      if(error||!data)throw error||new Error("Could not create the call.");
      newId=data.id;
      if(!activeCall||activeCall.id!==pendingId){
        try{await client.from("aeroshell_calls").update({status:"ended"}).eq("id",newId);}catch(_){}
        return;
      }
      activeCall=Object.assign({},data,{direction:"outgoing",peer:person,offerSent:false,peerRinging:false});
      renderCallOverlay("Calling…");
      ringTimer=null; // Keep the call active until either side ends it.

      // Notify the callee after local media is ready, but do not make ICE setup wait
      // for the push provider. Push delivery and TURN credential retrieval are independent.
      void (async()=>{
        try{
          const pushResult=await withCallTimeout(
            client.functions.invoke("whatsapp-push",{body:{action:"notify-call",callId:newId}}),
            6000,
            "Background call alert dispatch timed out."
          );
          if(pushResult.error)throw pushResult.error;
          const delivery=pushResult.data||{};
          const subscriptions=Number(delivery.subscriptions||0);
          const sent=Number(delivery.sent||0);
          const failed=Number(delivery.failed||0);
          if(sent<1){
            const reason=subscriptions<1
              ?"no enabled call-alert subscription"
              :"the push provider did not confirm delivery";
            console.warn("Background call alert was not confirmed; continuing call setup:",reason,delivery);
          }else if(failed>0){
            console.warn("Some background call alerts failed:",delivery);
          }
        }catch(pushError){
          console.warn("Initial background call alert dispatch failed:",pushError&&pushError.message||pushError);
        }finally{
          if(activeCall&&activeCall.id===newId&&phase!=="connected")startCallPushReminders(newId,client);
        }
      })();
      if(!activeCall||activeCall.id!==newId)return;
      renderCallOverlay("Calling…");
      const servers=await withCallTimeout(relayServers(newId),12000,"Secure relay setup timed out. Check the TURN configuration and connection, then try again.");
      if(!activeCall||activeCall.id!==newId)return;
      renderCallOverlay("Calling…");
      makePeer(activeCall,servers);
      const offer=await withCallTimeout(pc.createOffer(),8000,"The call offer could not be created. Try again.");
      await withCallTimeout(pc.setLocalDescription(offer),8000,"The local call description timed out. Try again.");
      if(!activeCall||activeCall.id!==newId)return;
      await withCallTimeout(sendSignal(activeCall,"offer",{type:"offer",sdp:pc.localDescription.sdp}),8000,"The call offer could not be delivered. Check the connection and try again.");
      if(activeCall&&activeCall.id===newId){
        activeCall.offerSent=true;
        activeCall.peerRinging=false;
        setPhase("outgoing");
        ringTimer=setTimeout(()=>{
          if(activeCall&&String(activeCall.id)===String(newId)&&phase!=="connected"){
            void endCall("No answer. The call ended.");
          }
        },60000);
        startOutgoingReachabilityPolling(newId);
      }
    }catch(error){
      const wasCancelled=!activeCall||(newId?activeCall.id!==newId:activeCall.id!==pendingId);
      if(newId)try{
        await transitionCallStatus({id:newId,caller_id:current.id,callee_id:person.id},"ended",client,current);
      }catch(statusError){console.warn("[calls] Failed call cleanup was not confirmed:",statusError&&statusError.message||statusError);}
      cleanupLocal();
      if(!wasCancelled)say(callFailureMessage(error,"Call could not start."));
    }finally{busy=false;}
  }
  async function receiveSignal(signal){
    const current=me(),client=db();
    if(!current||!current.isSupabase||!signal||!client||signal.to_user_id!==current.id||seenSignals.has(signal.id))return;
    seenSignals.add(signal.id);
    if(activeCall&&activeCall.id===signal.call_id&&activeCall.direction==="incoming"&&signal.kind==="offer"){
      incomingOffer=signal;void startIncomingRingtone();renderCallOverlay();startIncomingRingingAcknowledgement(activeCall.id,client);runPendingNotificationAction();return;
    }
    if(!activeCall||activeCall.id!==signal.call_id){
      if(signal.kind==="offer"){
        const {data,error}=await client.from("aeroshell_calls").select("id,caller_id,callee_id,status,created_at,media_type,group_call_id").eq("id",signal.call_id).eq("callee_id",current.id).eq("status","ringing").maybeSingle();
        if(error||!data||data.group_call_id)return;
        if(activeCall)return;
        const profileResult=await client.from("aeroshell_profiles").select("id,username,display_name,avatar_data").eq("id",data.caller_id).maybeSingle();
        const peer=profileResult.data||{id:data.caller_id,username:"contact"};
        activeCall=Object.assign({},data,{direction:"incoming",peer:{id:peer.id,username:peer.username,name:peer.display_name||peer.username,avatarData:peer.avatar_data||""}});
        incomingOffer=signal;phase="incoming";void startIncomingRingtone();renderCallOverlay();startIncomingRingingAcknowledgement(activeCall.id,client);runPendingNotificationAction();
        ringTimer=null; // Keep incoming audio looping until answered or ended.
      }else if(signal.kind==="ice"){
        const list=pendingSignals.get(signal.call_id)||[];list.push(signal);pendingSignals.set(signal.call_id,list);
      }
      return;
    }
    if(signal.kind==="fallback-request"&&activeCall.direction==="outgoing"){
      directFallbackAttempted=true;
      directFallbackRequested=true;
      void startDirectFallbackFromCaller();
      return;
    }
    if(signal.kind==="fallback-offer"&&activeCall.direction==="incoming"){
      await acceptDirectFallbackOffer(signal);
      return;
    }
    if(signal.kind==="fallback-answer"&&activeCall.direction==="outgoing"&&pc){
      const sdp=signal.payload&&signal.payload.sdp;
      if(typeof sdp==="string"&&pc.signalingState==="have-local-offer"){
        await pc.setRemoteDescription({type:"answer",sdp});
        directFallbackRemoteReady=true;
        await flushDirectFallbackCandidates();
        setPhase("connecting","Connecting through the encrypted direct fallback. Your network address may be visible to this contact…");
      }
      return;
    }
    if(signal.kind==="fallback-ice"){
      const candidate=signal.payload&&signal.payload.candidate;
      if(!candidate||typeof candidate.candidate!=="string")return;
      if(pc&&directFallbackRemoteReady){
        try{await pc.addIceCandidate(new RTCIceCandidate(candidate));}catch(error){console.warn("[calls] Direct-fallback candidate could not be added:",error&&error.message||error);}
      }else pendingDirectCandidates.push(candidate);
      return;
    }
    if(signal.kind==="answer"&&activeCall.direction==="outgoing"&&pc&&!directFallbackLocalStarted){
      const sdp=signal.payload&&signal.payload.sdp;
      if(typeof sdp==="string"&&!pc.remoteDescription&&pc.signalingState==="have-local-offer"){
        await pc.setRemoteDescription({type:"answer",sdp});await flushCandidates();setPhase("connecting");
        if(directFallbackRequested)void startDirectFallbackFromCaller();
      }
    }else if(signal.kind==="ice"){
      const candidate=signal.payload&&signal.payload.candidate;
      if(!candidate||typeof candidate.candidate!=="string")return;
      if(pc&&pc.remoteDescription){try{await pc.addIceCandidate(new RTCIceCandidate(candidate));}catch(_){}}
      else{const list=pendingSignals.get(signal.call_id)||[];list.push(signal);pendingSignals.set(signal.call_id,list);}
    }
  }
  function stopCallSignalPolling(){
    if(callSignalPollTimer!==null)clearInterval(callSignalPollTimer);
    callSignalPollTimer=null;
    callSignalPollGeneration++;
    callSignalPollBusy=false;
  }
  function startCallSignalPolling(callId){
    stopCallSignalPolling();
    const expectedId=String(callId),generation=callSignalPollGeneration;
    const poll=async()=>{
      if(generation!==callSignalPollGeneration)return;
      const call=activeCall,current=me(),client=db();
      if(!call||String(call.id)!==expectedId||!pc||!current||!client){
        stopCallSignalPolling();
        return;
      }
      if(callSignalPollBusy)return;
      callSignalPollBusy=true;
      try{
        const {data,error}=await client.from("aeroshell_call_signals")
          .select("id,call_id,from_user_id,to_user_id,kind,payload,created_at")
          .eq("call_id",expectedId).eq("to_user_id",current.id)
          .order("created_at",{ascending:true}).limit(200);
        if(error)throw error;
        for(const signal of data||[]){
          if(generation!==callSignalPollGeneration||!activeCall||String(activeCall.id)!==expectedId)break;
          if(!seenSignals.has(signal.id)){
            try{await receiveSignal(signal);}
            catch(error){seenSignals.delete(signal.id);throw error;}
          }
        }
      }catch(error){
        if(Date.now()-callSignalPollLastErrorAt>15000){
          console.warn("[calls] Signal recovery poll failed:",error&&error.message||error);
          callSignalPollLastErrorAt=Date.now();
        }
      }finally{
        if(generation===callSignalPollGeneration)callSignalPollBusy=false;
      }
    };
    void poll();
    callSignalPollTimer=setInterval(()=>void poll(),1800);
  }
  async function acceptCall(){
    if(!activeCall||phase!=="incoming"||busy)return;
    if(navigator.onLine===false){say(NO_INTERNET_MESSAGE);return;}
    if(!incomingOffer){
      setPendingNotificationAction({kind:"call",callId:String(activeCall.id),action:"accept"});
      acceptRequested=true;
      renderCallOverlay("Connecting…");
      return;
    }
    acceptRequested=false;
    stopIncomingRingtone();
    const current=me(),client=db(),call=activeCall;let statusAccepted=false;busy=true;
    if(ringTimer!==null)clearTimeout(ringTimer);ringTimer=null;
    callSetupTimer=setTimeout(()=>{if(activeCall&&activeCall.id===call.id&&phase!=="connected")void endCall("Call setup timed out. Check microphone permission, relay and internet, then try again.");},40000);
    try{
      setPhase("preparing","Connecting…");
      // Relay credentials are fetched only after the user taps Accept. The promise
      // is started before the Android permission prompt, so both waits overlap.
      const relaySetup=relayServers(call.id).then(servers=>({servers}),error=>({error}));
      beginNativeCallAudioSession();
      const grantedStream=await userMediaWithTimeout(call.media_type==="video",20000);
      if(!activeCall||activeCall.id!==call.id){grantedStream.getTracks().forEach(track=>track.stop());return;}
      localStream=grantedStream;
      const initialFacing=localStream.getVideoTracks()[0]?.getSettings?.().facingMode;
      cameraFacingMode=initialFacing==="environment"?"environment":"user";
      const relayResult=await withCallTimeout(relaySetup,12000,"Secure relay setup timed out. Check TURN configuration and connection, then try again.");
      if(relayResult.error)throw relayResult.error;
      const servers=relayResult.servers;
      if(!activeCall||activeCall.id!==call.id){localStream.getTracks().forEach(track=>track.stop());localStream=null;return;}
      setPhase("preparing","Connecting…");
      makePeer(call,servers);
      const offer=incomingOffer&&incomingOffer.payload&&incomingOffer.payload.sdp;
      if(!offer)throw new Error("The caller's offer is missing. Decline and ask them to call again.");
      await withCallTimeout(pc.setRemoteDescription({type:"offer",sdp:offer}),8000,"The caller's connection offer timed out. Ask them to call again.");
      if(!activeCall||activeCall.id!==call.id)return;
      await withCallTimeout(flushCandidates(),8000,"The relay candidates could not be prepared in time.");
      await transitionCallStatus(call,"accepted",client,current);
      statusAccepted=true;
      if(!activeCall||activeCall.id!==call.id)return;
      const answer=await withCallTimeout(pc.createAnswer(),8000,"The call answer could not be created.");
      await withCallTimeout(pc.setLocalDescription(answer),8000,"The local call description timed out.");
      if(!activeCall||activeCall.id!==call.id)return;
      await withCallTimeout(sendSignal(call,"answer",{type:"answer",sdp:pc.localDescription.sdp}),8000,"The call answer could not be delivered. Check the connection and try again.");
      clearPendingNotificationAction();
      setPhase("connecting","Connecting…");
      armInitialRelayFallback(call.id,pc);
    }catch(error){
      try{await transitionCallStatus(call,statusAccepted?"ended":"rejected",client,current);}
      catch(statusError){console.warn("[calls] Failed acceptance cleanup was not confirmed:",statusError&&statusError.message||statusError);}
      cleanupLocal();say(callFailureMessage(error,"Could not accept this call."));
    }
    finally{busy=false;}
  }
  async function notifyCallEnded(call,client=db()){
    if(!call||!call.id||!client||String(call.id).startsWith("pending-"))return;
    try{
      const {error}=await client.functions.invoke("whatsapp-push",{body:{action:"notify-call-ended",callId:String(call.id)}});
      if(error)console.warn("[calls] End-of-call push could not be sent:",error.message||error);
    }catch(error){console.warn("[calls] End-of-call push request failed:",error&&error.message||error);}
  }
  const CALL_MESSAGE_PREFIX="wa-call-event:v1:";
  async function persistCallEvent(call,client,current,outcomeOverride,connectedAtOverride){
    if(!call||!call.id||String(call.id).startsWith("pending-")||!client||!current||!current.id)return;
    const callerId=String(call.caller_id||""),calleeId=String(call.callee_id||"");
    if(!callerId||!calleeId||callerId===calleeId||![callerId,calleeId].includes(String(current.id)))return;
    const peerId=String(current.id)===callerId?calleeId:callerId;
    const mediaType=call.media_type==="video"?"video":"audio";
    const connectedTimestamp=String(connectedAtOverride||callConnectedAt||(callStart>0?new Date(callStart).toISOString():""));
    const connected=!!connectedTimestamp;
    const connectedStart=Date.parse(connectedTimestamp);
    const durationSeconds=connected?Math.max(0,Math.floor((Date.now()-(Number.isFinite(connectedStart)?connectedStart:Date.now()))/1000)):0;
    const outcome=outcomeOverride==="declined"?"declined":connected?"completed":"missed";
    const event={v:1,callId:String(call.id),callerId,calleeId,outcome,mediaType,durationSeconds};
    try{
      const {error}=await client.from("aeroshell_messages").insert({
        id:String(call.id),sender_id:String(current.id),recipient_id:peerId,group_id:null,
        body:CALL_MESSAGE_PREFIX+JSON.stringify(event),message_type:"text"
      });
      if(error&&error.code!=="23505")throw error;
      if(window.waBackend&&typeof window.waBackend.load==="function"){
        void window.waBackend.load().catch(loadError=>console.warn("[calls] Call card refresh failed:",loadError&&loadError.message||loadError));
      }
    }catch(error){console.warn("[calls] Could not write the call card to chat:",error&&error.message||error);}
  }
  async function transitionCallStatus(call,nextStatus,client=db(),current=me()){
    if(!call||!call.id)throw new Error("The call ID is missing.");
    if(!["accepted","rejected","ended"].includes(nextStatus))throw new Error("Invalid call-state transition.");
    if(!client||!current||!current.id||!current.isSupabase)throw new Error("Your WhatsApp session is not ready. Reopen the app while connected to the internet.");
    if(nextStatus==="accepted"&&String(call.callee_id)!==String(current.id))throw new Error("Only the person receiving this call can accept it.");
    if(nextStatus==="rejected"&&String(call.callee_id)!==String(current.id))throw new Error("Only the person receiving this call can decline it.");
    if(nextStatus==="ended"&&String(call.caller_id)!==String(current.id)&&String(call.callee_id)!==String(current.id))throw new Error("You are not a participant in this call.");
    const allowedStatuses=nextStatus==="ended"?["ringing","accepted"]:["ringing"];
    let serverFailure=null;
    const connectedAtForEnd=nextStatus==="ended"?(callConnectedAt||(callStart>0?new Date(callStart).toISOString():"")):"";
    try{
      if(connectedAtForEnd&&callConnectedId===String(call.id)&&callConnectedPromise){
        try{await withCallTimeout(callConnectedPromise,2500,"The connected-call marker is still being saved.");}
        catch(error){console.warn("[calls] Continuing call end with the local connection timestamp:",error&&error.message||error);}
      }
      const transitionBody={action:"transition-call",callId:String(call.id),status:nextStatus};
      if(connectedAtForEnd)transitionBody.connectedAt=connectedAtForEnd;
      const result=await withCallTimeout(
        client.functions.invoke("whatsapp-push",{body:transitionBody}),
        8000,
        "The call server did not confirm the status change in time."
      );
      if(!result.error&&result.data&&result.data.ok&&result.data.status===nextStatus){
        if(nextStatus==="rejected"||nextStatus==="ended")void persistCallEvent(call,client,current,nextStatus==="rejected"?"declined":undefined,connectedAtForEnd);
        return {status:result.data.status,changed:!!result.data.changed};
      }
      serverFailure=result.error||new Error(result.data&&result.data.reason||"The call server did not confirm the status change.");
    }catch(error){serverFailure=error;}
    console.warn("[calls] Server call-state transition failed; checking the database fallback:",serverFailure&&serverFailure.message||serverFailure);
    let directFailure=null;
    try{
      const fallbackPatch={status:nextStatus,updated_at:new Date().toISOString()};
      if(nextStatus==="ended"&&connectedAtForEnd)fallbackPatch.connected_at=connectedAtForEnd;
      const result=await withCallTimeout(
        client.from("aeroshell_calls").update(fallbackPatch)
          .eq("id",call.id).in("status",allowedStatuses).select("id,status").maybeSingle(),
        8000,
        "The call status update timed out."
      );
      if(result.error)directFailure=result.error;
      else if(result.data){
        if(nextStatus==="rejected"||nextStatus==="ended"){void notifyCallEnded(call,client);void persistCallEvent(call,client,current,nextStatus==="rejected"?"declined":undefined,connectedAtForEnd);}
        return {status:result.data.status,changed:true};
      }
    }catch(error){directFailure=error;}
    try{
      const latest=await withCallTimeout(
        client.from("aeroshell_calls").select("id,status").eq("id",call.id).maybeSingle(),
        6000,
        "Could not verify the latest call status."
      );
      const state=latest&&latest.data&&latest.data.status;
      if(!latest.error&&state===nextStatus){
        if(nextStatus==="rejected"||nextStatus==="ended")void persistCallEvent(call,client,current,nextStatus==="rejected"?"declined":undefined,connectedAtForEnd);
        return {status:state,changed:false};
      }
      if(!latest.error&&(nextStatus==="rejected"||nextStatus==="ended")&&["rejected","ended"].includes(state)){
        void persistCallEvent(call,client,current,nextStatus==="rejected"?"declined":undefined,connectedAtForEnd);
        return {status:state,changed:false};
      }
    }catch(error){directFailure=directFailure||error;}
    console.error("[calls] Call status transition was not confirmed:",directFailure&&directFailure.message||directFailure);
    throw new Error(nextStatus==="accepted"
      ?"The call was not accepted by the server. Check the connection and try again."
      :"WhatsApp could not confirm that the call ended. Check the internet on this phone, then try again.");
  }
  async function declineCall(expired){
    const call=activeCall;
    if(call){
      try{await transitionCallStatus(call,"rejected");}
      catch(error){
        console.warn("[calls] Decline was not confirmed:",error&&error.message||error);
        say(callFailureMessage(error,"Could not notify the other phone that the call was declined. Check your internet and retry."));
        return;
      }
    }
    cleanupLocal();if(!expired)say("Call declined.");
  }
  async function endCall(message){
    const call=activeCall;
    // Release the local camera, microphone and overlay immediately. Server
    // reconciliation continues with the captured call record and timestamp.
    const transition=call&&!String(call.id).startsWith("pending-")
      ?transitionCallStatus(call,"ended")
      :null;
    cleanupLocal();
    if(message)say(message);
    if(transition){
      try{await transition;}
      catch(error){
        console.warn("[calls] End-call status was not confirmed:",error&&error.message||error);
        say("The call ended on this phone, but the server could not confirm it. Check the internet connection.");
      }
    }
  }
  function applyMuteState(){
    const tracks=new Set();
    if(localStream)localStream.getAudioTracks().forEach(track=>tracks.add(track));
    if(pc)pc.getSenders().forEach(sender=>{if(sender.track&&sender.track.kind==="audio")tracks.add(sender.track);});
    tracks.forEach(track=>{track.enabled=!muted;});
  }
  function toggleMute(){
    muted=!muted;
    applyMuteState();
    updateMuteButton();
  }
  function toggleCamera(){
    cameraOff=!cameraOff;
    if(localStream)localStream.getVideoTracks().forEach(track=>{track.enabled=!cameraOff;});
    updateCameraButton();
  }
  async function switchCamera(){
    if(cameraSwitchBusy||!activeCall||activeCall.media_type!=="video")return;
    const oldTrack=localStream&&localStream.getVideoTracks()[0];
    if(!oldTrack)return say("The camera is still starting. Try switching again in a moment.");
    if(!navigator.mediaDevices||typeof navigator.mediaDevices.getUserMedia!=="function")return say("Camera switching is not supported by this device.");
    cameraSwitchBusy=true;updateCameraSwitchButton();
    let temporaryStream=null;
    const oldSettings=oldTrack.getSettings?oldTrack.getSettings():{};
    const currentId=String(oldSettings.deviceId||"");
    const currentFacing=oldSettings.facingMode==="environment"?"environment":oldSettings.facingMode==="user"?"user":cameraFacingMode;
    const nextFacing=currentFacing==="user"?"environment":"user";
    const videoBase={width:{ideal:640,max:640},height:{ideal:480,max:480},frameRate:{ideal:20,max:24}};
    try{
      const devices=await navigator.mediaDevices.enumerateDevices().catch(()=>[]);
      const cameras=devices.filter(device=>device.kind==="videoinput");
      const labelPattern=nextFacing==="environment"?/back|rear|environment/i:/front|user|facetime/i;
      let target=cameras.find(device=>labelPattern.test(device.label||"")&&device.deviceId!==currentId);
      if(!target&&cameras.length>1){
        const currentIndex=cameras.findIndex(device=>device.deviceId===currentId);
        target=cameras.find((device,index)=>device.deviceId!==currentId&&index!==currentIndex)||cameras.find(device=>device.deviceId!==currentId);
      }
      const attempts=[];
      attempts.push(Object.assign({facingMode:{exact:nextFacing}},videoBase));
      if(target&&target.deviceId)attempts.push(Object.assign({deviceId:{exact:target.deviceId}},videoBase));
      attempts.push(Object.assign({facingMode:{ideal:nextFacing}},videoBase));
      let lastError=null;
      for(const constraints of attempts){
        try{
          const candidate=await navigator.mediaDevices.getUserMedia({audio:false,video:constraints});
          const track=candidate.getVideoTracks()[0];
          if(!track){candidate.getTracks().forEach(t=>t.stop());continue;}
          const settings=track.getSettings?track.getSettings():{};
          const reportedFacing=settings.facingMode||"";
          const reportedId=String(settings.deviceId||"");
          const sameDevice=(currentId&&reportedId&&currentId===reportedId)||
            (currentFacing&&reportedFacing&&currentFacing===reportedFacing);
          if(sameDevice){
            candidate.getTracks().forEach(t=>t.stop());
            lastError=new Error("Android returned the same camera. Try again or check whether both cameras are available.");
            continue;
          }
          temporaryStream=candidate;
          break;
        }catch(error){lastError=error;}
      }
      if(!temporaryStream){
        const detail=lastError&&lastError.name==="NotAllowedError"?"Allow camera access in Android settings and try again.":"This device did not provide the opposite-facing camera to WhatsApp.";
        throw new Error(detail);
      }
      const newTrack=temporaryStream.getVideoTracks()[0];
      newTrack.enabled=!cameraOff;
      const sender=pc&&pc.getSenders().find(item=>item.track&&item.track.kind==="video");
      if(!sender||typeof sender.replaceTrack!=="function")throw new Error("The video connection is not ready to switch cameras yet.");
      await withCallTimeout(sender.replaceTrack(newTrack),6000,"The video connection did not accept the new camera.");
      localStream.removeTrack(oldTrack);
      localStream.addTrack(newTrack);
      const preview=$("#wa-call-local-video");
      if(preview){preview.srcObject=null;preview.srcObject=localStream;void preview.play().catch(()=>{});}
      oldTrack.stop();
      const switchedFacing=newTrack.getSettings?newTrack.getSettings().facingMode:"";
      cameraFacingMode=switchedFacing==="environment"||switchedFacing==="user"?switchedFacing:nextFacing;
      temporaryStream=null;
      updateCameraSwitchButton();
    }catch(error){
      say(error&&error.message||"Could not switch cameras. Check camera permission and try again.");
    }finally{
      if(temporaryStream)temporaryStream.getTracks().forEach(track=>{try{track.stop();}catch(_){}});
      cameraSwitchBusy=false;updateCameraSwitchButton();
    }
  }
  function openPicker(mediaType){
    const s=appState();
    const contacts=(s&&s.chats||[]).filter(person=>person.type==="person").slice().sort((a,b)=>String(a.name||a.username||"").localeCompare(String(b.name||b.username||"")));
    const rows=contacts.map(person=>{
      const name=String(person.name||person.username||"Contact"),username=String(person.username||"");
      const search=(name+" "+username).toLowerCase();
      return "<button class='wa-call-picker-row' type='button' data-wa-call-person='"+esc(person.id)+"' data-search='"+esc(search)+"' aria-label='Call "+esc(name)+"'><span class='wa-call-picker-avatar'>"+esc(person.avatar||String(name).slice(0,2).toUpperCase())+"</span><span class='wa-call-picker-copy'><strong>"+esc(name)+"</strong><small>@"+esc(username)+"</small></span><span class='wa-call-picker-action'>"+(mediaType==="video"?"Video":"Call")+"</span></button>";
    }).join("");
    const body="<p class='screen-description wa-call-picker-description'>Choose one of your accepted contacts for a "+(mediaType==="video"?"video":"voice")+" call.</p>"+(contacts.length?"<div class='dialog-field wa-call-picker-search-field'><label for='wa-call-picker-search'>Search contacts</label><input id='wa-call-picker-search' type='search' placeholder='Search name or username' autocomplete='off'></div><div class='wa-call-picker-count' id='wa-call-picker-count'>"+contacts.length+" contacts</div><div class='wa-call-picker-list' id='wa-call-picker-list'>"+rows+"</div><div class='empty-state wa-call-picker-no-match' id='wa-call-picker-no-match' hidden>No matching contacts found.</div>":"<div class='empty-state'>No accepted contacts yet. Use Find people to connect with someone first.</div>");
    bridge.openDialog("New "+(mediaType==="video"?"video":"voice")+" call",body,"<button class='secondary-button' data-action='close-dialog'>Cancel</button>");
    const backdrop=$("#dialog-backdrop");if(backdrop)backdrop.dataset.callMediaType=mediaType;
    const searchInput=$("#wa-call-picker-search");
    if(searchInput)searchInput.addEventListener("input",()=>{
      const query=String(searchInput.value||"").trim().toLowerCase();
      const items=Array.from(document.querySelectorAll("#wa-call-picker-list [data-wa-call-person]"));
      let visible=0;
      items.forEach(row=>{const matches=!query||String(row.dataset.search||"").includes(query);row.hidden=!matches;if(matches)visible++;});
      const count=$("#wa-call-picker-count");if(count)count.textContent=visible+" contact"+(visible===1?"":"s");
      const empty=$("#wa-call-picker-no-match");if(empty)empty.hidden=visible>0;
    });
  }

  async function recoverIncomingOffer(callId,userId,client){
    const {data,error}=await client.from("aeroshell_call_signals")
      .select("id,call_id,from_user_id,to_user_id,kind,payload,created_at")
      .eq("call_id",callId).eq("to_user_id",userId).eq("kind","offer")
      .order("created_at",{ascending:true}).limit(1);
    if(!error&&data&&data[0]){
      // A realtime event can be seen before its call row is ready. Let the
      // recovery query re-process that exact offer instead of dropping it.
      seenSignals.delete(data[0].id);
      await receiveSignal(data[0]);
    }
  }
  async function restorePendingNotificationAction(){
    const current=me(),client=db();
    if(!pendingNotificationAction||!current||!current.isSupabase||!client)return false;
    return recoverPendingNotificationCall(current,client);
  }
  async function pollIncomingCallState(options={}){
    const current=me(),client=db();
    if(!current||!current.isSupabase||!client||(!options.force&&document.visibilityState==="hidden")||incomingPollBusy)return;
    incomingPollBusy=true;
    try{
      if(activeCall&&String(activeCall.id).startsWith("pending-"))return;
      if(activeCall){
        const tracked=activeCall;
        const {data:row,error}=await client.from("aeroshell_calls")
          .select("id,caller_id,callee_id,status,created_at,media_type,group_call_id")
          .eq("id",tracked.id).maybeSingle();
        if(error){
          if(Date.now()-incomingPollLastErrorAt>15000){console.warn("[calls] Could not reconcile call status:",error.message||error);incomingPollLastErrorAt=Date.now();}
          return;
        }
        if(!row)return;
        if(row.status==="rejected"||row.status==="ended"){
          const direction=tracked.direction;
          cleanupLocal();
          if(direction==="outgoing"&&row.status==="rejected")say("The other person declined the call.");
          else if(row.status==="ended")say("The call has ended.");
          return;
        }
        tracked.status=row.status;
        if(row.status==="accepted"&&tracked.direction==="outgoing"&&phase==="outgoing"){
          setPhase("connecting","Connecting…");
          if(pc)armInitialRelayFallback(tracked.id,pc);
        }
        if(tracked.direction==="incoming"&&phase==="incoming"&&!incomingOffer)await recoverIncomingOffer(tracked.id,current.id,client);
        return;
      }
      const pending=pendingNotificationAction;
      if(pending&&pending.kind==="call"&&pending.callId){
        const {data:target,error:targetError}=await client.from("aeroshell_calls")
          .select("id,caller_id,callee_id,status,created_at,media_type,group_call_id")
          .eq("id",pending.callId).eq("callee_id",current.id).maybeSingle();
        if(!targetError&&target){
          const resumable=target.status==="ringing"||(target.status==="accepted"&&pending.action==="accept");
          if(resumable&&!target.group_call_id){
            await showIncomingCallRecord(target);
            if(activeCall&&String(activeCall.id)===String(target.id)&&phase==="incoming"&&!incomingOffer)await recoverIncomingOffer(target.id,current.id,client);
            else if(activeCall&&String(activeCall.id)===String(target.id))runPendingNotificationAction();
            return;
          }
          if(["rejected","ended"].includes(target.status)||(target.status==="accepted"&&pending.action!=="accept")){
            clearPendingNotificationAction();acceptRequested=false;
            return;
          }
        }
      }
      const {data:rows,error}=await client.from("aeroshell_calls")
        .select("id,caller_id,callee_id,status,created_at,media_type,group_call_id")
        .eq("callee_id",current.id).eq("status","ringing").is("group_call_id",null)
        .order("created_at",{ascending:false}).limit(1);
      if(error){
        if(Date.now()-incomingPollLastErrorAt>15000){console.warn("[calls] Could not check incoming calls:",error.message||error);incomingPollLastErrorAt=Date.now();}
        return;
      }
      const row=rows&&rows[0];
      if(!row)return;
      await showIncomingCallRecord(row);
      if(activeCall&&activeCall.direction==="incoming"&&String(activeCall.id)===String(row.id)&&phase==="incoming"&&!incomingOffer){
        await recoverIncomingOffer(row.id,current.id,client);
      }
    }catch(error){
      if(Date.now()-incomingPollLastErrorAt>15000){console.warn("[calls] Incoming-call recovery failed:",error&&error.message||error);incomingPollLastErrorAt=Date.now();}
    }finally{incomingPollBusy=false;}
  }
  function ensureIncomingCallPolling(userId){
    const next=String(userId||"");
    if(!next)return;
    if(incomingPollTimer!==null&&incomingPollUser===next)return;
    if(incomingPollTimer!==null)clearInterval(incomingPollTimer);
    incomingPollUser=next;
    // The initial exact-call recovery is awaited by subscribe().
    // Realtime is the low-latency path; this foreground poll is the recovery
    // path for missed inserts or reconnect windows, not the only call transport.
    incomingPollTimer=setInterval(()=>void pollIncomingCallState(),2000);
    if(!incomingPollVisibilityHandler){
      incomingPollVisibilityHandler=()=>{if(document.visibilityState==="visible")void pollIncomingCallState();};
      document.addEventListener("visibilitychange",incomingPollVisibilityHandler);
      window.addEventListener("online",incomingPollVisibilityHandler);
    }
  }
  function stopIncomingCallPolling(){
    if(incomingPollTimer!==null)clearInterval(incomingPollTimer);
    incomingPollTimer=null;incomingPollUser="";
    if(incomingPollVisibilityHandler){
      document.removeEventListener("visibilitychange",incomingPollVisibilityHandler);
      window.removeEventListener("online",incomingPollVisibilityHandler);
      incomingPollVisibilityHandler=null;
    }
  }
  async function recoverPendingNotificationCall(current,client){
    const pending=pendingNotificationAction;
    if(!pending||pending.kind!=="call"||!pending.callId||!current||!client)return false;
    if(pendingRecoveryPromise)return pendingRecoveryPromise;
    pendingRecoveryPromise=(async()=>{
      const {data:target,error:targetError}=await withCallTimeout(
        client.from("aeroshell_calls").select("id,caller_id,callee_id,status,created_at,media_type,group_call_id")
          .eq("id",pending.callId).eq("callee_id",current.id).maybeSingle(),
        8000,
        "The incoming call could not be restored from the server."
      );
      if(targetError)throw targetError;
      if(!target||target.group_call_id||!["ringing","accepted"].includes(target.status)||
         (target.status==="accepted"&&pending.action!=="accept")){
        if(target&&["rejected","ended"].includes(target.status)){clearPendingNotificationAction();acceptRequested=false;}
        return false;
      }
      if(activeCall&&String(activeCall.id)!==String(target.id)){
        if(phase==="connected"||(pc&&pc.connectionState==="connected")){
          say("Another call is already connected on this device. End it before accepting a different call.");
          return false;
        }
        const keepPending=pendingNotificationAction;
        cleanupLocal();
        if(keepPending)setPendingNotificationAction(keepPending);
      }
      if(!activeCall||String(activeCall.id)!==String(target.id))await showIncomingCallRecord(target,{force:true});
      if(!activeCall||String(activeCall.id)!==String(target.id))return false;
      if(pending.action==="accept"){acceptRequested=true;renderCallOverlay("Connecting…");}
      const {data:offers,error:offerError}=await withCallTimeout(
        client.from("aeroshell_call_signals").select("id,call_id,from_user_id,to_user_id,kind,payload,created_at")
          .eq("call_id",target.id).eq("to_user_id",current.id).eq("kind","offer")
          .order("created_at",{ascending:true}).limit(1),
        8000,
        "The caller connection offer could not be recovered."
      );
      if(offerError)throw offerError;
      if(offers&&offers[0]){
        // Reattach the exact offer even if an earlier realtime callback marked it seen.
        incomingOffer=offers[0];seenSignals.add(offers[0].id);phase="incoming";acceptRequested=false;
        renderCallOverlay();runPendingNotificationAction();
      }else if(pending.action==="accept"){
        acceptRequested=true;renderCallOverlay("Connecting…");
      }
      return !!(activeCall&&String(activeCall.id)===String(target.id));
    })();
    try{return await pendingRecoveryPromise;}
    finally{pendingRecoveryPromise=null;}
  }

  async function subscribe(){
    const current=me(),client=db();
    if(!current||!current.isSupabase||!client)return false;
    ensureIncomingCallPolling(current.id);
    if(!callChannel||channelUser!==current.id){
      if(callChannel)void client.removeChannel(callChannel);
      channelUser=current.id;
      callChannel=client.channel("wa-calls-"+current.id)
        .on("postgres_changes",{event:"INSERT",schema:"public",table:"aeroshell_calls",filter:"callee_id=eq."+current.id},event=>void showIncomingCallRecord(event.new))
        .on("postgres_changes",{event:"INSERT",schema:"public",table:"aeroshell_call_signals",filter:"to_user_id=eq."+current.id},event=>void receiveSignal(event.new).catch(error=>say(error instanceof Error?error.message:"Call signaling failed.")))
        .on("postgres_changes",{event:"UPDATE",schema:"public",table:"aeroshell_calls"},event=>{
          const row=event.new;if(!activeCall||row.id!==activeCall.id)return;
          activeCall.status=row.status;
          if(row.status==="rejected"||row.status==="ended"){
            const who=activeCall.direction;cleanupLocal();
            if(who==="outgoing"&&row.status==="rejected")say("The other person declined the call.");
            else if(row.status==="ended")say("The call has ended.");
          }else if(row.status==="accepted"&&activeCall.direction==="outgoing"&&phase==="outgoing"){
            setPhase("connecting","Connecting…");
            if(pc)armInitialRelayFallback(activeCall.id,pc);
          }
        }).subscribe((status,error)=>{
          if(status==="SUBSCRIBED")console.info("[calls] Live call events connected.");
          else if(status==="CHANNEL_ERROR"||status==="TIMED_OUT"||status==="CLOSED")console.warn("[calls] Realtime call events unavailable; foreground recovery remains active.",status,error&&error.message||"");
        });
    }
    const restored=await recoverPendingNotificationCall(current,client);
    if(!restored&&!activeCall){
      const {data,error}=await client.from("aeroshell_calls")
        .select("id,caller_id,callee_id,status,created_at,media_type,group_call_id")
        .eq("callee_id",current.id).eq("status","ringing").is("group_call_id",null)
        .order("created_at",{ascending:false}).limit(5);
      if(!error&&data){
        for(const call of data){
          const {data:offers,error:offerError}=await client.from("aeroshell_call_signals")
            .select("id,call_id,from_user_id,to_user_id,kind,payload,created_at")
            .eq("call_id",call.id).eq("to_user_id",current.id).eq("kind","offer")
            .order("created_at",{ascending:true}).limit(1);
          if(!offerError&&offers&&offers[0]){await receiveSignal(offers[0]);if(activeCall)break;}
        }
      }
    }
    void pollIncomingCallState({force:true});
    return restored;
  }
  document.addEventListener("click",event=>{
    const actionEl=event.target.closest("[data-action],[data-menu-action],[data-dialog-action],[data-wa-call],[data-wa-call-person]");
    if(!actionEl)return;
    const action=actionEl.dataset.action||actionEl.dataset.menuAction||"",dialogAction=actionEl.dataset.dialogAction||"",callAction=actionEl.dataset.waCall||"";
    if(["voice-call","video-call","new-voice-call","new-video-call","call-entry"].includes(action)){
      event.preventDefault();event.stopImmediatePropagation();
      const current=me();if(!current||!current.isSupabase){say("Sign in with your Supabase account to call.");return;}
      if(action==="voice-call"||action==="video-call"){
        const person=bridge.getCurrentChat();if(!person||person.type!=="person"){say("Open a person's chat before starting a call.");return;}
        void startCall(person,action==="video-call"?"video":"audio");
      }else if(action==="call-entry"){
        const id=actionEl.dataset.chatId,s=(appState()&&appState().chats)||[],person=s.find(c=>String(c.id)===String(id)&&c.type==="person"),media=actionEl.dataset.mediaType==="video"?"video":"audio";
        if(person)void startCall(person,media);else openPicker(media);
      }else openPicker(action==="new-video-call"?"video":"audio");
      return;
    }
    if(actionEl.dataset.waCallPerson){
      event.preventDefault();event.stopImmediatePropagation();
      const id=actionEl.dataset.waCallPerson,s=appState(),person=(s&&s.chats||[]).find(c=>String(c.id)===String(id)),media=$("#dialog-backdrop")?.dataset.callMediaType==="video"?"video":"audio";
      bridge.closeDialog();if(person)void startCall(person,media);
      return;
    }
    if(dialogAction==="wa-start-call"){
      event.preventDefault();event.stopImmediatePropagation();const media=actionEl.dataset.mediaType==="video"?"video":"audio";openPicker(media);return;
    }
    if(callAction){
      event.preventDefault();event.stopImmediatePropagation();
      if(callAction==="accept")void acceptCall();
      else if(callAction==="decline")void declineCall(false);
      else if(callAction==="end")void endCall();
      else if(callAction==="mute")toggleMute();
      else if(callAction==="camera")toggleCamera();
      else if(callAction==="switch-camera")void switchCamera();
      else if(callAction==="speaker")toggleSpeaker();
      else if(callAction==="minimize")minimizeCall();
      else if(callAction==="restore")restoreCall();
    }
  },true);
  window.WhatsAppCalls={
    subscribe,
    setCustomRingtone,
    resetRingtone,
    previewRingtone,
    getRingtoneInfo,
    setRingtoneVolume,
    start:(person,type)=>startCall(person,type==="video"?"video":"audio"),
    openPicker,
    accept:()=>acceptCall(),
    decline:()=>declineCall(false),
    handleNotificationAction,
    restorePendingNotificationAction,
    hasPendingNotificationAction:()=>!!pendingNotificationAction,
    resume:()=>{if(me()&&me().isSupabase){void restorePendingNotificationAction().catch(error=>console.warn("[calls] Cold-start call restoration failed:",error&&error.message||error));void pollIncomingCallState({force:true});}},
    cleanup:()=>{cleanupLocal();stopIncomingCallPolling();if(callChannel&&db())void db().removeChannel(callChannel);callChannel=null;channelUser="";},
    getPhase:()=>phase,
    onPeerPresenceChanged:syncOutgoingRingingStatus
  };
})();