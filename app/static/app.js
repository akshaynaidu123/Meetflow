import { parseApiResponse } from "./api-response.js";
import { filterMeetings } from "./meeting-list.js";
import { queuePendingIceCandidate, takePendingIceCandidates, clearPendingIceCandidates } from "./ice-candidate-queue.js";

const $ = (s, root=document) => root.querySelector(s);
const $$ = (s, root=document) => [...root.querySelectorAll(s)];
const runtimeConfig = window.MEETFLOW_RUNTIME_CONFIG || {};
const MAX_SOCKET_RECONNECT_ATTEMPTS = 8;
const MAX_SOCKET_RECONNECT_DELAY_MS = 30000;
function apiEndpoint(path){return (runtimeConfig.apiBaseUrl||"")+path;}
function inviteOrigin(){return runtimeConfig.clientOrigin||location.origin;}
function webSocketBase(){
 if(runtimeConfig.webSocketUrl)return runtimeConfig.webSocketUrl;
 const protocol=location.protocol==="https:"?"wss":"ws";
 return protocol+"://"+location.host;
}
const hdVideoConstraints = {width:{ideal:1280},height:{ideal:720},frameRate:{ideal:30,max:30}};
const state = {
  meeting: null, participantId: null, displayName: "Guest", ws: null,
  localStream: null, screenStream: null, peers: new Map(), peerNames: new Map(), pendingIce: new Map(),
  peerPresence: new Map(), isHost: false, meetingStartedAt: 0, elapsedTimer: null, statsTimer: null,
  speakerMeters: new Map(), speakerTimer: null, audioContext: null, activeSpeakerId: null, pinnedParticipantId: null,
  selfHidden: false, mirrorSelf: false, recognition: null, captionTimers: new Map(), recordingPeers: new Set(),
  muted: false, cameraOff: false, screenSharing: false, recorder: null,
  recordingChunks: [], recordingStarted: 0, recordingTimer: null, chat: [],
  joined: false, raisedHand: false, focus: false, mediaReady: false,
  reconnectTimer: null, reconnectResetTimer: null, reconnectAttempts: 0, intentionalDisconnect: false,
  startingMeeting: false, notesDirty: false, ending: false, cleanupPromise: null
};
const controlIcons = {
  micOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 9v5a3 3 0 0 0 5.1 2.1M15 9V5a3 3 0 0 0-5.8-1M5 10v2a7 7 0 0 0 11.6 5.3M19 10v2a7 7 0 0 1-.4 2.3M12 19v3m-4 0h8M3 3l18 18"/></svg>',
  cameraOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M16 10l5-3v10l-5-3M3 6h12a1 1 0 0 1 1 1v2M16 15v2a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7m-1-6 20 20"/></svg>',
  recording: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/></svg>',
  recordStop: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="8"/><rect x="9" y="9" width="6" height="6" rx="1" fill="currentColor" stroke="none"/></svg>'
};
const backdrop = $("#modalBackdrop"), modalContent = $("#modalContent");
const meetingShell = $("#meetingShell");
const meetingEndedDialog = $("#meetingEndedDialog");
let modalReturnFocus = null;
const rtcConfig = {iceServers:[{urls:"stun:stun.l.google.com:19302"}]};
const heroDemoVideo = $(".hero-demo-video");
const reducedMotionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
if (heroDemoVideo && reducedMotionPreference.matches) heroDemoVideo.pause();
reducedMotionPreference.addEventListener("change", event => {
  if (!heroDemoVideo) return;
  if (event.matches) heroDemoVideo.pause();
  else heroDemoVideo.play().catch(error => console.warn("Homepage video playback could not start:", error));
});
const highlightsCarousel = $("#highlightsCarousel");
if (highlightsCarousel) {
  const highlightSlides = $$(".highlight-slide", highlightsCarousel);
  const highlightDots = $$(".highlight-dot", highlightsCarousel);
  const highlightPosition = $("#highlightPosition");
  const highlightPause = $("#highlightPause");
  let activeHighlight = 0;
  let highlightTimer = null;
  let highlightsPaused = false;
  let highlightsHovered = false;
  let highlightsFocused = false;

  function syncHighlightTimer() {
    window.clearInterval(highlightTimer);
    highlightTimer = null;
    if (highlightsPaused || highlightsHovered || highlightsFocused || document.hidden || reducedMotionPreference.matches) return;
    highlightTimer = window.setInterval(() => showHighlight(activeHighlight + 1), 6500);
  }
  function showHighlight(index) {
    activeHighlight = (index + highlightSlides.length) % highlightSlides.length;
    highlightSlides.forEach((slide, slideIndex) => {
      const isActive = slideIndex === activeHighlight;
      slide.hidden = !isActive;
      slide.setAttribute("aria-hidden", String(!isActive));
      highlightDots[slideIndex].classList.toggle("is-active", isActive);
      if (isActive) highlightDots[slideIndex].setAttribute("aria-current", "true");
      else highlightDots[slideIndex].removeAttribute("aria-current");
    });
    highlightPosition.textContent = `${String(activeHighlight + 1).padStart(2, "0")} / ${String(highlightSlides.length).padStart(2, "0")}`;
    syncHighlightTimer();
  }

  highlightDots.forEach((dot, index) => dot.addEventListener("click", () => showHighlight(index)));
  $("#highlightPrevious").addEventListener("click", () => showHighlight(activeHighlight - 1));
  $("#highlightNext").addEventListener("click", () => showHighlight(activeHighlight + 1));
  highlightPause.addEventListener("click", () => {
    highlightsPaused = !highlightsPaused;
    highlightPause.innerHTML = highlightsPaused ? "▶ <span>Play</span>" : "Ⅱ <span>Pause</span>";
    highlightPause.setAttribute("aria-label", highlightsPaused ? "Resume automatic slides" : "Pause automatic slides");
    highlightPause.setAttribute("aria-pressed", String(highlightsPaused));
    syncHighlightTimer();
  });
  highlightsCarousel.addEventListener("pointerenter", () => {
    highlightsHovered = true;
    syncHighlightTimer();
  });
  highlightsCarousel.addEventListener("pointerleave", () => {
    highlightsHovered = false;
    syncHighlightTimer();
  });
  highlightsCarousel.addEventListener("focusin", () => {
    highlightsFocused = true;
    syncHighlightTimer();
  });
  highlightsCarousel.addEventListener("focusout", event => {
    if (highlightsCarousel.contains(event.relatedTarget)) return;
    highlightsFocused = false;
    syncHighlightTimer();
  });
  document.addEventListener("visibilitychange", syncHighlightTimer);
  reducedMotionPreference.addEventListener("change", syncHighlightTimer);
  syncHighlightTimer();
}

function toast(message) {
  const el = document.createElement("div"); el.className="toast"; el.textContent=message;
  $("#toastRegion").append(el); setTimeout(()=>el.remove(),3500);
}
function announce(message) {
  toast(message);
  if (!("speechSynthesis" in window) || typeof window.SpeechSynthesisUtterance !== "function") return;
  try {
    window.speechSynthesis.speak(new window.SpeechSynthesisUtterance(message));
  } catch (error) {
    console.warn("Voice announcement could not be played:", error);
  }
}
function setControlIcon(button, icon, label) {
  button.querySelector("span").innerHTML = icon;
  button.title = label;
  button.setAttribute("aria-label", label);
}
async function api(url, options={}) {
  const res = await fetch(apiEndpoint(url),{headers:{"Content-Type":"application/json"},credentials:"include",cache:"no-store",...options});
  return parseApiResponse(res);
}
function openModal(html){if(backdrop.hidden)modalReturnFocus=document.activeElement;backdrop.classList.toggle("meeting-modal",!meetingShell.hidden);modalContent.innerHTML=html;backdrop.hidden=false;requestAnimationFrame(()=>$("#closeModal")?.focus());}
function closeModal(){cleanupSettingsMedia();backdrop.hidden=true;backdrop.classList.remove("meeting-modal");modalContent.innerHTML="";const leaveButton=$("#leaveMeeting");if(leaveButton?.hasAttribute("aria-haspopup"))leaveButton.setAttribute("aria-expanded","false");if(modalReturnFocus?.isConnected)modalReturnFocus.focus();modalReturnFocus=null;}
$("#closeModal").addEventListener("click",closeModal);
backdrop.addEventListener("click",e=>{if(e.target===backdrop)closeModal();});
backdrop.addEventListener("keydown",event=>{
 if(event.key==="Escape"){event.preventDefault();closeModal();return;}
 if(event.key!=="Tab")return;
 const focusable=$$("button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])",backdrop).filter(element=>element.getClientRects().length);
 if(!focusable.length)return;
 const first=focusable[0],last=focusable[focusable.length-1];
 if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
 else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
});
function joinForm(code=""){
  openModal(`<div class="section-kicker">WELCOME TO MEETFLOW</div><h2 id="modalTitle">Join a meeting</h2><p>Enter the meeting code and the name you want others to see.</p><form id="joinForm"><div class="form-field"><label for="joinName">Your display name</label><input id="joinName" maxlength="60" required placeholder="e.g. Navya" autocomplete="name"></div><div class="form-field"><label for="joinCode">Meeting code or link</label><input id="joinCode" value="${escapeAttr(code)}" required placeholder="e.g. A1B2C3D4"></div><button class="btn btn-primary" type="submit">Continue to meeting →</button></form>`);
  $("#joinForm").addEventListener("submit",async e=>{
    e.preventDefault();const name=$("#joinName").value.trim(), raw=$("#joinCode").value.trim();
    const match=raw.match(/[A-Z0-9]{8}/i); if(!match){toast("Enter a valid 8-character meeting code or link.");return;}
    try{const m=await api(`/api/meetings/${match[0].toUpperCase()}`);closeModal();await enterLobby(m,name);}catch(err){
      if(err.code==="MEETING_ENDED"){closeModal();await finishMeetingEnded({reason:"host_ended"});return;}
      if(err.code==="MEETING_CANCELLED"||err.code==="MEETING_NOT_FOUND"){closeModal();await finishMeetingUnavailable(err.message);return;}
      toast(err.message);
    }
  });
}
function scheduleForm(title="",description=""){
 openModal(`<div class="section-kicker">PLAN AHEAD</div><h2 id="modalTitle">Schedule a meeting</h2><p>Create a meeting and share the invite link when you're ready.</p><form id="scheduleForm">
 <div class="form-field"><label>Meeting title</label><input id="schedTitle" value="${escapeAttr(title)}" required maxlength="160" placeholder="Weekly team sync"></div>
 <div class="form-field"><label>Description / agenda (optional)</label><textarea id="schedDesc" rows="2" maxlength="4000" placeholder="What would you like to discuss?">${escapeHtml(description)}</textarea></div>
 <div class="form-field"><label>Date and time</label><input id="schedDate" type="datetime-local" required></div>
 <div class="form-field"><label>Duration</label><select id="schedDuration"><option value="15">15 minutes</option><option value="30" selected>30 minutes</option><option value="45">45 minutes</option><option value="60">1 hour</option><option value="90">1.5 hours</option><option value="120">2 hours</option></select></div>
 <button class="btn btn-primary" type="submit">Save scheduled meeting →</button></form>`);
 const date=new Date(Date.now()+3600000);date.setMinutes(Math.ceil(date.getMinutes()/15)*15,0,0);$("#schedDate").value=new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);
 $("#scheduleForm").addEventListener("submit",async e=>{e.preventDefault();try{const dateVal=new Date($("#schedDate").value);if(dateVal<=new Date())throw new Error("Choose a future date and time.");const m=await api("/api/meetings",{method:"POST",body:JSON.stringify({title:$("#schedTitle").value.trim(),description:$("#schedDesc").value.trim(),scheduled_at:dateVal.toISOString(),duration_minutes:Number($("#schedDuration").value)})});closeModal();toast("Meeting scheduled and saved.");await loadMeetings();openCreated(m,true);}catch(err){toast(err.message);}});
}
function escapeHtml(s=""){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function escapeAttr(s=""){return escapeHtml(s).replace(/`/g,"&#96;");}
function preferredMediaConstraints(constraints){
 return {...constraints,video:constraints.video?{...hdVideoConstraints,...(typeof constraints.video==="object"?constraints.video:{})}:false};
}
async function captureMedia(constraints){
 try{return await navigator.mediaDevices.getUserMedia(preferredMediaConstraints(constraints));}
 catch(error){
  if(!constraints.video||!["OverconstrainedError","TypeError"].includes(error.name))throw error;
  console.warn("Preferred HD camera settings are unavailable; retrying with browser defaults.",error);
  toast("Your camera doesn't support the preferred HD settings. Using its best available quality.");
  return navigator.mediaDevices.getUserMedia({...constraints,video:true});
 }
}
async function preferVideoResolution(sender){
 try{
  const parameters=sender.getParameters();
  if(!("degradationPreference" in parameters))return;
  parameters.degradationPreference="maintain-resolution";
  await sender.setParameters(parameters);
 }catch(error){
  console.warn("Could not prioritize video resolution for this connection.",error);
 }
}
function setMeetingLaunchStatus(title,message){
 $("#meetingLaunchTitle").textContent=title;
 $("#meetingLaunchMessage").textContent=message;
}
function hideMeetingLaunch(){
 $("#meetingLaunch").hidden=true;
}
async function createMeeting(){
 if(state.startingMeeting)return;
 state.startingMeeting=true;
 const startedAt=performance.now();
 setMeetingLaunchStatus("Creating your meeting","Setting up your Meetflow room.");
 $("#meetingLaunch").hidden=false;
 $$("#startMeeting,#startMeeting2").forEach(button=>{button.disabled=true;button.setAttribute("aria-busy","true");});
 try{
  const m=await api("/api/meetings",{method:"POST",body:JSON.stringify({title:"Quick Meetflow meeting",description:""})});
  setMeetingLaunchStatus("Preparing your meeting","Review your terms and device settings before joining.");
  await new Promise(resolve=>setTimeout(resolve,Math.max(0,900-(performance.now()-startedAt))));
  hideMeetingLaunch();
  void loadMeetings();
  await enterLobby(m,"Guest");
 }catch(e){hideMeetingLaunch();toast(`Couldn't start your meeting: ${e.message}`);}
 finally{
  state.startingMeeting=false;
  $$("#startMeeting,#startMeeting2").forEach(button=>{button.disabled=false;button.removeAttribute("aria-busy");});
 }
}
function openCreated(m,scheduled){
 const inviteUrl=`${inviteOrigin()}/?meeting=${m.code}`;
 openModal(`<div class="section-kicker">${scheduled?"MEETING SCHEDULED":"YOUR ROOM IS READY"}</div><h2 id="modalTitle">${escapeHtml(m.title)}</h2><p>${scheduled?"Your meeting has been saved.":"Share this invite link with the people you want to meet."}</p><div class="form-field"><label>Meeting code</label><input readonly value="${m.code}" id="createdCode"></div><div class="form-field"><label>Invitation link</label><input readonly value="${inviteUrl}" id="createdLink"></div><button class="btn btn-primary" id="copyCreated">Copy invitation link</button><button class="btn btn-secondary" id="enterCreated">${scheduled?"Open meeting":"Join meeting now"} →</button>`);
 $("#copyCreated").onclick=async()=>{await navigator.clipboard.writeText(inviteUrl).catch(()=>{});toast("Invite link copied if clipboard permission is available.");};
 $("#enterCreated").onclick=async()=>{closeModal();joinForm(m.code);};
}
$("#startMeeting").onclick=()=>createMeeting();$("#startMeeting2").onclick=()=>createMeeting();
$("#openJoin").onclick=()=>joinForm();$("#openJoin2").onclick=()=>joinForm();$("#openSchedule").onclick=scheduleForm;
$("#refreshMeetings").onclick=loadMeetings;
$("#signOut").onclick=async()=>{try{await api("/api/auth/logout",{method:"POST"});location.replace("/");}catch(error){toast(`Couldn't sign out: ${error.message}`);}};

function setProfileShortcut(profile){
 const button=$("#openProfile"),avatar=$("#profileTriggerAvatar"),name=$("#profileTriggerName");
 if(!button||!profile)return;
 const label=(profile.displayName||profile.email||"Profile").trim();
 name.textContent=label.split(/\s+/)[0]||"Profile";
 avatar.innerHTML=`<span>${escapeHtml((label[0]||"M").toUpperCase())}</span>`;
 if(profile.avatarUrl&&profile.avatarUrl.startsWith("https://res.cloudinary.com/"))avatar.innerHTML=`<img src="${escapeAttr(profile.avatarUrl)}" alt="">`;
 button.hidden=false;
}
async function getProfile(){
 const result=await api("/api/profile");
 setProfileShortcut(result.profile);
 return result.profile;
}
function profileMarkup(profile){
 const authLabels={google:"Google",password:"Email and password","email-code":"Email code"};
 const methods=(profile.authMethods||[]).map(method=>authLabels[method]||"Email").join(" · ")||"Email";
 const created=profile.createdAt?new Date(profile.createdAt).toLocaleDateString(undefined,{year:"numeric",month:"long",day:"numeric"}):"Not available";
 const initials=(profile.displayName||profile.email||"M").trim().charAt(0).toUpperCase()||"M";
 const forgotUrl=new URL("/forgot-password",runtimeConfig.clientOrigin||location.origin).href;
 const avatar=profile.avatarUrl&&profile.avatarUrl.startsWith("https://res.cloudinary.com/")
  ?`<img id="profilePhotoPreview" src="${escapeAttr(profile.avatarUrl)}" alt="Profile photo">`
  :`<span id="profilePhotoInitial" aria-hidden="true">${escapeHtml(initials)}</span>`;
 return `<div class="section-kicker">ACCOUNT SETTINGS</div><h2 id="modalTitle">Your profile</h2><p>Manage your personal information and account security.</p>
  <div class="profile-settings">
   <section class="profile-settings-section" aria-labelledby="profilePersonalTitle"><h3 id="profilePersonalTitle">Personal information</h3>
    <form id="profileForm"><div class="profile-identity"><div class="profile-photo-preview" id="profilePhotoPreviewWrap">${avatar}</div><div><b>${escapeHtml(profile.displayName||"Meetflow member")}</b><small>${profile.emailVerified?"Verified email":"Email not verified"}</small></div></div>
     <div class="form-field"><label for="profileDisplayName">Full name</label><input id="profileDisplayName" name="displayName" value="${escapeAttr(profile.displayName||"")}" maxlength="60" autocomplete="name" required></div>
     <div class="form-field"><label for="profileEmail">Email address</label><input id="profileEmail" type="email" value="${escapeAttr(profile.email||"")}" readonly aria-describedby="profileEmailHelp"><small id="profileEmailHelp">Email changes require a separate verification flow.</small></div>
     <div class="profile-facts"><div><span>Account created</span><b>${escapeHtml(created)}</b></div><div><span>Sign-in methods</span><b>${escapeHtml(methods)}</b></div></div>
     <div class="profile-form-actions"><button class="btn btn-primary" id="saveProfile" type="submit">Save personal information</button><button class="btn btn-ghost" id="cancelProfileEdit" type="button">Cancel</button></div>
    </form>
   </section>
   <section class="profile-settings-section" aria-labelledby="profilePhotoTitle"><h3 id="profilePhotoTitle">Profile photo</h3><p>Choose a JPEG, PNG, or WebP image up to 5 MB.</p>
    <form id="profileAvatarForm"><div class="form-field"><label for="profileAvatarFile">Choose a photo</label><input id="profileAvatarFile" type="file" accept="image/jpeg,image/png,image/webp"><small id="profilePhotoStatus" aria-live="polite">A preview appears before upload.</small></div>
     <div class="profile-photo-actions"><button class="btn btn-secondary" id="uploadProfilePhoto" type="submit" disabled>Upload photo</button>${profile.avatarUrl?'<button class="btn btn-ghost" id="removeProfilePhoto" type="button">Remove photo</button>':""}</div>
    </form>
   </section>
   <section class="profile-settings-section" aria-labelledby="profileSecurityTitle"><h3 id="profileSecurityTitle">Password and security</h3>
    ${profile.hasPassword?`<form id="changeProfilePassword"><div class="form-field"><label for="profileCurrentPassword">Current password</label><input id="profileCurrentPassword" type="password" autocomplete="current-password" required></div><div class="form-field"><label for="profileNewPassword">New password</label><input id="profileNewPassword" type="password" minlength="8" maxlength="128" autocomplete="new-password" required></div><div class="form-field"><label for="profileConfirmPassword">Confirm new password</label><input id="profileConfirmPassword" type="password" minlength="8" maxlength="128" autocomplete="new-password" required></div><label class="profile-password-toggle"><input id="showProfilePasswords" type="checkbox"> Show passwords</label><p class="profile-form-message" id="profilePasswordMessage" aria-live="polite"></p><button class="btn btn-primary" id="changePasswordButton" type="submit">Change password</button></form>`:`<p>This account currently signs in with ${profile.authMethods?.includes("google")?"Google or email code":"email code"}. To set an email password, use the verified password-recovery flow.</p><a class="btn btn-secondary" href="${escapeAttr(forgotUrl)}">Set or reset password</a>`}
   </section>
   <section class="profile-settings-section" aria-labelledby="profileAccountTitle"><h3 id="profileAccountTitle">Account and session</h3><p>Your account session is active in this browser. Signing out clears this browser's session cookie.</p><button class="btn btn-ghost" id="profileSignOut" type="button">Sign out</button></section>
  </div>`;
}
function showProfileModal(profile){
 openModal(profileMarkup(profile));
 setProfileShortcut(profile);
 const profileForm=$("#profileForm");
 $("#cancelProfileEdit").addEventListener("click",closeModal);
 profileForm.addEventListener("submit",async event=>{
  event.preventDefault();const button=$("#saveProfile");button.disabled=true;button.setAttribute("aria-busy","true");
  try{const result=await api("/api/profile",{method:"PATCH",body:JSON.stringify({displayName:$("#profileDisplayName").value.trim()})});showProfileModal(result.profile);toast("Profile updated.");}
  catch(error){toast(error.message);button.disabled=false;button.removeAttribute("aria-busy");}
 });
 const photoForm=$("#profileAvatarForm"),fileInput=$("#profileAvatarFile"),uploadButton=$("#uploadProfilePhoto"),photoStatus=$("#profilePhotoStatus");
 let selectedFile=null,previewUrl=null;
 fileInput.addEventListener("change",()=>{
  selectedFile=fileInput.files?.[0]||null;
  if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=null;
  if(!selectedFile){uploadButton.disabled=true;photoStatus.textContent="A preview appears before upload.";return;}
  if(!["image/jpeg","image/png","image/webp"].includes(selectedFile.type)||selectedFile.size>5*1024*1024){selectedFile=null;fileInput.value="";uploadButton.disabled=true;photoStatus.textContent="Choose a JPEG, PNG, or WebP image up to 5 MB.";return;}
  previewUrl=URL.createObjectURL(selectedFile);const wrap=$("#profilePhotoPreviewWrap");wrap.innerHTML=`<img id="profilePhotoPreview" src="${escapeAttr(previewUrl)}" alt="Selected profile photo preview">`;
  uploadButton.disabled=false;photoStatus.textContent=`Preview ready: ${selectedFile.name} (${(selectedFile.size/1024/1024).toFixed(2)} MB).`;
 });
 photoForm.addEventListener("submit",async event=>{
  event.preventDefault();if(!selectedFile)return;
  uploadButton.disabled=true;uploadButton.setAttribute("aria-busy","true");photoStatus.textContent="Uploading profile photo…";
  try{const response=await fetch(apiEndpoint("/api/profile/avatar"),{method:"POST",credentials:"include",cache:"no-store",headers:{"Content-Type":selectedFile.type},body:selectedFile});const result=await parseApiResponse(response);if(previewUrl)URL.revokeObjectURL(previewUrl);showProfileModal(result.profile);toast("Profile photo updated.");}
  catch(error){photoStatus.textContent=error.message;uploadButton.disabled=false;uploadButton.removeAttribute("aria-busy");}
 });
 $("#removeProfilePhoto")?.addEventListener("click",async()=>{
  if(!window.confirm("Remove your profile photo?"))return;
  const button=$("#removeProfilePhoto");button.disabled=true;button.setAttribute("aria-busy","true");
  try{const result=await api("/api/profile/avatar",{method:"DELETE"});showProfileModal(result.profile);toast("Profile photo removed.");}
  catch(error){toast(error.message);button.disabled=false;button.removeAttribute("aria-busy");}
 });
 $("#showProfilePasswords")?.addEventListener("change",event=>["#profileCurrentPassword","#profileNewPassword","#profileConfirmPassword"].forEach(selector=>$(selector).type=event.target.checked?"text":"password"));
 $("#changeProfilePassword")?.addEventListener("submit",async event=>{
  event.preventDefault();const button=$("#changePasswordButton"),message=$("#profilePasswordMessage");button.disabled=true;button.setAttribute("aria-busy","true");message.textContent="";
  try{await api("/api/profile/password/change",{method:"POST",body:JSON.stringify({currentPassword:$("#profileCurrentPassword").value,newPassword:$("#profileNewPassword").value,confirmPassword:$("#profileConfirmPassword").value})});event.currentTarget.reset();message.textContent="Password changed successfully.";button.disabled=false;button.removeAttribute("aria-busy");toast("Password changed.");}
  catch(error){message.textContent=error.message;button.disabled=false;button.removeAttribute("aria-busy");}
 });
 $("#profileSignOut").onclick=()=>$("#signOut").click();
}
$("#openProfile")?.addEventListener("click",async()=>{
 const button=$("#openProfile");button.disabled=true;button.setAttribute("aria-busy","true");
 try{showProfileModal(await getProfile());}
 catch(error){toast(error.message);if(error.status===401)button.hidden=true;}
 finally{button.disabled=false;button.removeAttribute("aria-busy");}
});
void getProfile().catch(()=>{});

let cachedMeetings=[];
let activeMeetingFilter="all";
function renderMeetings(){
 const container=$("#meetingList");
 const query=$("#meetingSearch").value.trim().toLowerCase();
 const meetings=filterMeetings(cachedMeetings,query,activeMeetingFilter);
 if(!meetings.length&&!query&&cachedMeetings.length===0){
  container.innerHTML=`<div class="empty-state"><b>No meetings yet</b><p>Create or schedule a meeting and it will appear here.</p></div>`;
  return;
 }
 if(!meetings.length){
  container.innerHTML=`<div class="empty-state"><b>No meetings match</b><p>Try a different search or filter.</p></div>`;
  return;
 }
 container.innerHTML=meetings.map(m=>`<article class="meeting-card"><h3>${escapeHtml(m.title)}</h3><p>${escapeHtml(m.description||"A Meetflow meeting")}</p><div class="meeting-meta">${m.scheduled_at?`◷ ${new Date(m.scheduled_at).toLocaleString()}`:"Instant meeting"} · ${m.duration_minutes} min · <b>${escapeHtml(m.code)}</b></div><div class="meeting-actions"><button class="btn btn-primary small" data-join="${m.code}">Join →</button><button class="btn btn-secondary small" data-copy="${m.code}">Copy invite</button></div></article>`).join("");
 $$('[data-join]',container).forEach(button=>button.onclick=()=>joinForm(button.dataset.join));
 $$('[data-copy]',container).forEach(button=>button.onclick=async()=>{try{await navigator.clipboard.writeText(`${inviteOrigin()}/?meeting=${button.dataset.copy}`);toast("Invitation copied.");}catch{toast("Copy unavailable; open the meeting to copy its link.");}});
}
function updateMeetingInsights(meetings){
 const upcoming=meetings.filter(meeting=>meeting.scheduled_at&&new Date(meeting.scheduled_at)>new Date()).sort((a,b)=>new Date(a.scheduled_at)-new Date(b.scheduled_at));
 $("#savedMeetingCount").textContent=meetings.length;
 $("#upcomingMeetingCount").textContent=upcoming.length;
 $("#instantMeetingCount").textContent=meetings.filter(meeting=>!meeting.scheduled_at).length;
 $("#nextMeetingTitle").textContent=upcoming[0]?.title||"Nothing scheduled";
 $("#nextMeetingTime").textContent=upcoming[0]?new Date(upcoming[0].scheduled_at).toLocaleString():"Plan your next conversation";
}
async function loadMeetings(){
 try{cachedMeetings=await api("/api/meetings");updateMeetingInsights(cachedMeetings);renderMeetings();}
 catch(e){$("#meetingList").innerHTML=`<div class="empty-state"><b>Couldn't load meetings</b><p>${escapeHtml(e.message)}</p></div>`;}
}
$("#meetingSearch").addEventListener("input",renderMeetings);
$$('[data-meeting-filter]').forEach(button=>button.addEventListener("click",()=>{
 activeMeetingFilter=button.dataset.meetingFilter;
 $$('[data-meeting-filter]').forEach(filter=>{
  const active=filter===button;
  filter.classList.toggle("is-active",active);
  filter.setAttribute("aria-pressed",String(active));
 });
 renderMeetings();
}));
loadMeetings();

function makeId(){return crypto.randomUUID?crypto.randomUUID():`${Date.now()}-${Math.random().toString(36).slice(2)}`;}
async function enterLobby(meeting,name){
 state.meeting=meeting;state.displayName=name||"Guest";state.participantId=makeId();
 openModal(`<div class="section-kicker">MEETING LOBBY</div><h2 id="modalTitle">Ready to join?</h2><p>${escapeHtml(meeting.title)} · ${escapeHtml(meeting.code)}</p><div class="form-field"><label for="lobbyName">Display name</label><input id="lobbyName" maxlength="60" value="${escapeAttr(state.displayName)}" required></div><fieldset class="lobby-devices"><legend>Choose your devices</legend><label><input id="lobbyCamera" type="checkbox" checked> Camera on</label><label><input id="lobbyMic" type="checkbox" checked> Microphone on</label><p id="deviceStatus" aria-live="polite">Camera and microphone are selected. Your browser will ask for permission when you join.</p></fieldset><details class="meeting-terms"><summary>Read Terms &amp; Conditions</summary><div><p>By joining, you agree to participate respectfully and understand that your selected camera and microphone may be shared with everyone in this meeting.</p><p>Meeting links can be used by anyone who has them. Do not share links publicly. Get clear consent from participants before recording or sharing meeting content. Recordings made with this app stay in your browser for download.</p><p>Meeting details and notes are stored by this local app. Meetflow is a development demo, not an emergency service or a place for sensitive information.</p></div></details><label class="terms-accept"><input id="acceptTerms" type="checkbox"><span>I agree to the Terms &amp; Conditions.</span></label><button class="btn btn-primary" id="joinNow" disabled>Join meeting →</button>`);
 const acceptTerms=$("#acceptTerms"),joinButton=$("#joinNow"),deviceStatus=$("#deviceStatus");
 acceptTerms.addEventListener("change",()=>{joinButton.disabled=!acceptTerms.checked;});
 joinButton.onclick=async()=>{
  if(!acceptTerms.checked)return;
  const constraints={video:$("#lobbyCamera").checked,audio:$("#lobbyMic").checked};
  let preparedStream=null;
  if(constraints.video||constraints.audio){
   joinButton.disabled=true;
   joinButton.textContent="Checking devices…";
   deviceStatus.textContent="Allow the selected devices in your browser prompt.";
   try{preparedStream=await captureMedia(constraints);}
   catch(error){
    const availableStreams=[];
    const unavailableDevices=[];
    for(const device of ["video","audio"]){
     if(!constraints[device])continue;
     try{availableStreams.push(await captureMedia({video:device==="video",audio:device==="audio"}));}
     catch(deviceError){unavailableDevices.push(`${device==="video"?"Camera":"Microphone"}: ${deviceError.message}`);}
    }
    const availableTracks=availableStreams.flatMap(stream=>stream.getTracks());
    if(availableTracks.length){
     preparedStream=new MediaStream(availableTracks);
     if(unavailableDevices.length){
      deviceStatus.textContent=`${unavailableDevices.join(". ")}. Joining with the available device.`;
      toast("One selected device could not start. Joining with the available device.");
     }
    }else{
     deviceStatus.textContent=`Couldn't access the selected devices: ${error.message}. Joining with camera and microphone off; you can enable them from the meeting controls.`;
     toast("Couldn't access the selected devices. Joining without camera or microphone.");
    }
   }
  }
  if(backdrop.hidden){preparedStream?.getTracks().forEach(track=>track.stop());return;}
  state.displayName=$("#lobbyName").value.trim()||"Guest";
  closeModal();
  await startMeeting(preparedStream);
 };
}
function updateLocalMediaControls(){
 const hasAudio=!!state.localStream?.getAudioTracks().length;
 const hasVideo=!!state.localStream?.getVideoTracks().length;
 $("#toggleMic").classList.toggle("active",!hasAudio||state.muted);
 $("#toggleCam").classList.toggle("active",!hasVideo||state.cameraOff);
 const micLabel=hasAudio?(state.muted?"Unmute":"Mute"):"Enable mic";
 const cameraLabel=hasVideo?(state.cameraOff?"Start video":"Stop video"):"Start video";
 $("#toggleMic").querySelector("small").textContent=micLabel;
 $("#toggleCam").querySelector("small").textContent=cameraLabel;
 setControlIcon($("#toggleMic"),state.muted||!hasAudio?controlIcons.micOff:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8"/></svg>',micLabel);
 setControlIcon($("#toggleCam"),state.cameraOff||!hasVideo?controlIcons.cameraOff:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3z"/></svg>',cameraLabel);
}
async function negotiatePeerMedia(peerId,pc){
 const negotiate=async()=>{
  if(state.ws?.readyState!==WebSocket.OPEN)return;
  if(pc.signalingState!=="stable"){
   pc.addEventListener("signalingstatechange",negotiate);
   return;
  }
  pc.removeEventListener("signalingstatechange",negotiate);
  try{
   const offer=await pc.createOffer();
   await pc.setLocalDescription(offer);
   sendSignal({type:"offer",target:peerId,description:pc.localDescription});
  }catch(error){console.error(error);toast("Could not add your camera or microphone to the meeting.");}
 };
 if(state.ws?.readyState!==WebSocket.OPEN)state.ws?.addEventListener("open",negotiate,{once:true});
 else await negotiate();
}
async function enableLocalMedia(constraints={video:true,audio:true}){
 try{
  const incoming=await captureMedia(constraints);
  const existingTracks=state.localStream?.getTracks()||[];
  state.localStream=new MediaStream([...existingTracks,...incoming.getTracks()]);
  state.mediaReady=true;
  state.muted=!state.localStream.getAudioTracks().length;
  state.cameraOff=!state.localStream.getVideoTracks().length;
  const tile=$(`[data-peer="${CSS.escape(state.participantId)}"]`);
  if(tile)setVideoStream(tile.querySelector("video"),state.localStream,tile.querySelector(".avatar-fallback"),true);
  updateLocalMediaControls();
  updateLocalState();
  for(const [peerId,pc] of state.peers){
   let addedTrack=false;
   for(const track of incoming.getTracks()){
    if(pc.getSenders().some(sender=>sender.track===track))continue;
    const sender=pc.addTrack(track,state.localStream);
    if(track.kind==="video")await preferVideoResolution(sender);
    addedTrack=true;
   }
   if(addedTrack)void negotiatePeerMedia(peerId,pc);
  }
  return true;
 }catch(error){
  toast(`Camera/microphone unavailable: ${error.message}. You can still join and retry from the meeting controls.`);
  updateLocalMediaControls();
  return false;
 }
}
function setConnectionStatus(label, connected=false){
 const status=$("#connectionStatus");
 status.classList.toggle("connected",connected);
 const labelNode=status.querySelector("span");
 if(labelNode)labelNode.textContent=label;
}
function formatElapsed(milliseconds){
 const totalSeconds=Math.max(0,Math.floor(milliseconds/1000));
 const hours=Math.floor(totalSeconds/3600),minutes=Math.floor(totalSeconds%3600/60),seconds=totalSeconds%60;
 return hours?`${String(hours).padStart(2,"0")}:${String(minutes).padStart(2,"0")}:${String(seconds).padStart(2,"0")}`:`${String(minutes).padStart(2,"0")}:${String(seconds).padStart(2,"0")}`;
}
function updateMeetingStats(){
 const count=state.peers.size+1;
 $("#participantCount").textContent=String(count);
 $("#peopleCount").textContent=`${count} ${count===1?"participant":"participants"}`;
 if(state.meetingStartedAt)$("#meetingElapsed").textContent=formatElapsed(Date.now()-state.meetingStartedAt);
}
function updateRecordingNotice(){
 const local=state.recorder?.state==="recording";
 if(local){$("#recordingNotice").textContent=`Recording locally · ${formatElapsed(Date.now()-state.recordingStarted)}. Ask participants for consent; Meetflow does not upload this file.`;return;}
 $("#recordingNotice").textContent=state.recordingPeers.size?"A participant is recording a local stream. Meetflow does not upload it.":"Local recordings stay in this browser. Ask for consent before recording.";
}
async function updateNetworkMeasurements(){
 if(!state.joined)return;
 const samples=[];
 for(const pc of state.peers.values()){
  try{
   const stats=await pc.getStats();
   for(const report of stats.values()){
    if(report.type==="candidate-pair"&&report.state==="succeeded"&&report.nominated&&Number.isFinite(report.currentRoundTripTime))samples.push(report.currentRoundTripTime*1000);
   }
  }catch{}
 }
 const status=$("#networkStatus");
 if(!samples.length){status.textContent=state.peers.size?"Media path is connecting; network measurement unavailable":"Signaling connected; waiting for peer media";return;}
 const rtt=Math.round(Math.max(...samples));
 const quality=rtt<150?"Low latency":rtt<400?"Moderate latency":"High latency";
 status.textContent=`${quality} · ${rtt} ms round-trip`;
 status.classList.toggle("network-degraded",rtt>=400);
}
function stopSpeakerMeter(peerId){
 const meter=state.speakerMeters.get(peerId);if(!meter)return;
 try{meter.source.disconnect();meter.analyser.disconnect();}catch{}
 state.speakerMeters.delete(peerId);
 if(state.activeSpeakerId===peerId)state.activeSpeakerId=null;
 $(`[data-peer="${CSS.escape(peerId)}"]`)?.classList.remove("speaking");
}
function startSpeakerMeter(peerId,stream){
 if(state.speakerMeters.has(peerId)||!stream?.getAudioTracks().length||!window.AudioContext)return;
 try{
  state.audioContext??=new AudioContext();
  if(state.audioContext.state==="suspended")void state.audioContext.resume();
  const source=state.audioContext.createMediaStreamSource(stream),analyser=state.audioContext.createAnalyser();
  analyser.fftSize=512;source.connect(analyser);
  state.speakerMeters.set(peerId,{source,analyser,data:new Uint8Array(analyser.fftSize),lastActive:0});
  state.speakerTimer??=window.setInterval(()=>{
   const now=performance.now();let activeSpeaker=null;
   for(const [id,meter] of state.speakerMeters){
    meter.analyser.getByteTimeDomainData(meter.data);
    let energy=0;for(const sample of meter.data){const value=(sample-128)/128;energy+=value*value;}
    const aboveThreshold=Math.sqrt(energy/meter.data.length)>.035;
    if(aboveThreshold)meter.lastActive=now;
    const active=now-meter.lastActive<500;
    $(`[data-peer="${CSS.escape(id)}"]`)?.classList.toggle("speaking",active);
    if(active)activeSpeaker=id;
   }
   state.activeSpeakerId=activeSpeaker;
   if(!state.speakerMeters.size){window.clearInterval(state.speakerTimer);state.speakerTimer=null;}
  },180);
 }catch(error){console.warn("Audio level detection is unavailable in this browser.",error?.name||"Error");}
}
function clearMeetingIntervals(){
 for(const key of ["elapsedTimer","statsTimer","speakerTimer"]){if(state[key]!==null){window.clearInterval(state[key]);state[key]=null;}}
 state.meetingStartedAt=0;
}
function clearReconnectTimer(){
 if(state.reconnectTimer!==null){window.clearTimeout(state.reconnectTimer);state.reconnectTimer=null;}
}
function clearReconnectResetTimer(){
 if(state.reconnectResetTimer!==null){window.clearTimeout(state.reconnectResetTimer);state.reconnectResetTimer=null;}
}
function scheduleSocketReconnect(){
 if(!state.joined||state.intentionalDisconnect)return;
 if(state.reconnectAttempts>=MAX_SOCKET_RECONNECT_ATTEMPTS){
  setConnectionStatus("Connection lost");
  toast("Meeting signaling could not reconnect. Leave and rejoin the meeting to try again.");
  return;
 }
 const delay=Math.min(1000*2**state.reconnectAttempts,MAX_SOCKET_RECONNECT_DELAY_MS);
 state.reconnectAttempts++;
 setConnectionStatus(`Reconnecting in ${Math.ceil(delay/1000)}s`);
 state.reconnectTimer=window.setTimeout(()=>{state.reconnectTimer=null;connectMeetingSocket();},delay);
}
async function verifyMeetingBeforeReconnect(socket){
 try{
  await api(`/api/meetings/${state.meeting.code}`);
 }catch(error){
  if(error.code==="MEETING_ENDED"){await finishMeetingEnded({reason:"host_ended"});return;}
  if(error.code==="MEETING_CANCELLED"||error.code==="MEETING_NOT_FOUND"){
   await finishMeetingUnavailable(error.message);return;
  }
 }
 if(state.ws!==socket||!state.joined)return;
 scheduleSocketReconnect();
}
function clearRemotePeers(){
 for(const [peerId,pc] of state.peers){pc.close();stopSpeakerMeter(peerId);$(`[data-peer="${CSS.escape(peerId)}"]`)?.remove();}
 state.peers.clear();state.peerNames.clear();state.peerPresence.clear();state.pendingIce.clear();state.recordingPeers.clear();state.pinnedParticipantId=null;renderPeople();updateMeetingStats();updateRecordingNotice();
}
function connectMeetingSocket(){
 if(!state.joined||!state.meeting)return;
 clearReconnectTimer();
 let socket;
 try{
  socket=new WebSocket(`${webSocketBase()}/ws/${state.meeting.code}/${encodeURIComponent(state.participantId)}`);
 }catch(error){
  console.warn("Meeting signaling connection could not start.",error);
  scheduleSocketReconnect();
  return;
 }
 state.ws=socket;
 socket.onopen=()=>{
  if(state.ws!==socket)return;
  const wasReconnecting=state.reconnectAttempts>0;
  clearReconnectResetTimer();
  if(wasReconnecting)state.reconnectResetTimer=window.setTimeout(()=>{state.reconnectAttempts=0;state.reconnectResetTimer=null;},30000);
  setConnectionStatus("Connected",true);
  updateLocalState();
  toast(wasReconnecting?"Reconnected to meeting.":"Connected to meeting.");
 };
 socket.onmessage=async event=>{
  if(state.ws!==socket)return;
  let message;try{message=JSON.parse(event.data);}catch{return;}
  await handleSignal(message);
 };
 socket.onerror=()=>{};
 socket.onclose=()=>{
  if(state.ws!==socket)return;
  setConnectionStatus("Disconnected");
  if(!state.joined||state.intentionalDisconnect)return;
  clearReconnectResetTimer();
  clearRemotePeers();
  void verifyMeetingBeforeReconnect(socket);
 };
}
function updateLeaveButtonAccessibility(){
 const button=$("#leaveMeeting");if(!button)return;
 button.setAttribute("aria-label",state.isHost?"Meeting exit options":"Leave meeting");
 button.title=state.isHost?"Leave meeting or end it for everyone":"Leave meeting";
 button.classList.toggle("has-host-options",state.isHost);
 if(state.isHost){button.setAttribute("aria-haspopup","dialog");button.setAttribute("aria-controls","modalBackdrop");}
 else{button.removeAttribute("aria-haspopup");button.removeAttribute("aria-controls");}
}
async function startMeeting(preparedStream=null){
 state.ending=false;state.cleanupPromise=null;
 clearMeetingIntervals();
 meetingShell.hidden=false;document.body.style.overflow="hidden";
 $("#roomTitle").textContent=state.meeting.title;$("#roomCode").textContent=state.meeting.code;
 $("#videoGrid").innerHTML="";$("#chatMessages").innerHTML=`<div class="chat-empty">Say hello to get the conversation started.</div>`;$("#chatUnread").hidden=true;state.unreadMessages=0;state.peers.clear();state.peerNames.clear();state.peerPresence.clear();state.pendingIce.clear();state.recordingPeers.clear();state.chat=[];state.isHost=false;state.pinnedParticipantId=null;state.selfHidden=false;state.raisedHand=false;state.screenSharing=false;state.focus=false;state.boardItems=[];state.notesDirty=false;
 updateLeaveButtonAccessibility();state.meetingStartedAt=Date.now();updateMeetingStats();
 state.elapsedTimer=window.setInterval(updateMeetingStats,1000);
 state.statsTimer=window.setInterval(()=>void updateNetworkMeasurements(),5000);
 $("#networkStatus").textContent="Waiting for connection measurements";
 $("#recordingNotice").textContent="Local recordings stay in this browser. Ask for consent before recording.";
 $("#pollList").innerHTML=`<p class="small-muted">Loading polls...</p>`;
 state.localStream=preparedStream;state.mediaReady=!!preparedStream;state.muted=!preparedStream?.getAudioTracks().some(track=>track.enabled);state.cameraOff=!preparedStream?.getVideoTracks().some(track=>track.enabled);
 addVideoTile(state.participantId,state.displayName,state.localStream,true);
 if(state.localStream?.getAudioTracks().length&&!state.muted)startSpeakerMeter(state.participantId,state.localStream);
 updateLocalMediaControls();
 clearReconnectResetTimer();state.joined=true;state.intentionalDisconnect=false;state.reconnectAttempts=0;
 connectMeetingSocket();
 hideMeetingLaunch();
 $("#stageCaption").textContent=`${state.displayName} · ${state.meeting.title}`;
 try{const n=await api(`/api/meetings/${state.meeting.code}/notes`);$("#meetingNotes").value=n.content||"";state.notesDirty=false;}catch(error){$("#notesSaveStatus").textContent=`Notes could not be loaded: ${error.message}`;}
 renderPeople();updateMeetingStats();void loadPolls();
}
function sendSignal(msg){if(state.ws&&state.ws.readyState===WebSocket.OPEN)state.ws.send(JSON.stringify(msg));}
async function handleSignal(msg){
 if(msg.type==="meeting-ended"){
  await finishMeetingEnded(msg);
  return;
 }
 if(state.ending)return;
 if(msg.type==="error"){toast(msg.message);return;}
 if(msg.type==="existing-peers"){
  state.isHost=Boolean(msg.self?.isHost);
  updateLeaveButtonAccessibility();
  if($("#clearBoard"))$("#clearBoard").disabled=!state.isHost;
  for(const participant of msg.participants||[]){state.peerPresence.set(participant.id,participant);state.peerNames.set(participant.id,participant.name||"Guest");}
  for(const id of msg.peers||[])await makePeer(id,true);
  for(const entry of msg.chatHistory||[])appendChat(entry.name||"Guest",entry.message,entry.time,entry.from===state.participantId);
  renderPeople();updateMeetingStats();syncPollPermissions();
  if(Array.isArray(msg.whiteboard)){state.boardItems=[...msg.whiteboard];if(state.boardContext)redrawWhiteboard();}
  return;
 }
 if(msg.type==="peer-joined"){
  if(msg.participant){state.peerPresence.set(msg.peerId,msg.participant);state.peerNames.set(msg.peerId,msg.participant.name||"Guest");}
  await makePeer(msg.peerId,false);renderPeople();updateMeetingStats();return;
 }
 if(msg.type==="peer-left"){removePeer(msg.peerId);return;}
 if(msg.type==="offer"){
  let pc=state.peers.get(msg.from);if(!pc)pc=await makePeer(msg.from,false);
   try{await pc.setRemoteDescription(new RTCSessionDescription(msg.description));await flushPendingIce(msg.from,pc);const answer=await pc.createAnswer();await pc.setLocalDescription(answer);sendSignal({type:"answer",target:msg.from,description:pc.localDescription});}catch(e){console.error(e);toast("Could not establish a peer connection.");}return;
 }
  if(msg.type==="answer"){const pc=state.peers.get(msg.from);if(pc)try{await pc.setRemoteDescription(new RTCSessionDescription(msg.description));await flushPendingIce(msg.from,pc);}catch(e){console.error(e);}return;}
  if(msg.type==="ice"){
   if(!msg.candidate)return;
   const pc=state.peers.get(msg.from);
   if(!pc||!pc.remoteDescription){if(!queuePendingIceCandidate(state.pendingIce,msg.from,msg.candidate))console.warn("Pending ICE candidate queue limit reached.");return;}
   try{await pc.addIceCandidate(new RTCIceCandidate(msg.candidate));}catch(e){console.warn("ICE candidate ignored",e);}
   return;
  }
 if(msg.type==="chat"){appendChat(msg.name||"Guest",msg.message,msg.time,false);return;}
 if(msg.type==="state"){
  const previous=state.peerPresence.get(msg.from)||{};
  const participant={...previous,...msg};state.peerPresence.set(msg.from,participant);state.peerNames.set(msg.from,participant.name||"Guest");
  const tile=$(`[data-peer="${CSS.escape(msg.from)}"]`);
  if(tile){
   tile.dataset.name=participant.name||"Guest";tile.querySelector(".tile-name").textContent=participant.name||"Guest";
   tile.querySelector(".tile-state").textContent=`${participant.muted?"Mic off":"Mic on"} · ${participant.cameraOff?"Camera off":"Camera on"}${participant.presenting?" · Sharing":""}`;
   const video=tile.querySelector("video"),fallback=tile.querySelector(".avatar-fallback");
   if(participant.cameraOff)fallback.style.display="grid";else if(video.srcObject?.getVideoTracks().some(track=>track.readyState==="live"))video.play().then(()=>{fallback.style.display="none";}).catch(()=>{});
  }
  renderPeople();return;
 }
 if(msg.type==="reaction"){showReaction(msg.from,msg.emoji);return;}
 if(msg.type==="raise-hand"){
  const participant=state.peerPresence.get(msg.from)||{};participant.raised=Boolean(msg.raised);participant.name=msg.name||participant.name;state.peerPresence.set(msg.from,participant);renderPeople();
  if(msg.raised)toast(`${participant.name||"A participant"} raised a hand.`);return;
 }
 if(msg.type==="caption"){showCaption(msg.from,msg.name,msg.text);return;}
 if(msg.type==="recording"){
  if(msg.active)state.recordingPeers.add(msg.from);else state.recordingPeers.delete(msg.from);
  updateRecordingNotice();
  toast(msg.active?`${msg.name||"A participant"} started a local recording.`:`${msg.name||"A participant"} stopped recording.`);return;
 }
 if(msg.type==="poll-refresh"){void loadPolls();return;}
 if(msg.type==="notes-refresh"){
  if(document.activeElement!==$("#meetingNotes")&&!state.notesDirty)try{const latest=await api(`/api/meetings/${state.meeting.code}/notes`);$("#meetingNotes").value=latest.content||"";$("#notesSaveStatus").textContent="Notes updated by another participant.";}catch{}
  return;
 }
 if(msg.type==="whiteboard-stroke"){state.boardItems??=[];state.boardItems.push(msg.stroke);if(state.boardItems.length>100)state.boardItems.shift();renderWhiteboardItem(msg.stroke);return;}
 if(msg.type==="whiteboard-text"){state.boardItems??=[];state.boardItems.push(msg.item);if(state.boardItems.length>100)state.boardItems.shift();renderWhiteboardItem(msg.item);return;}
 if(msg.type==="whiteboard-clear"){state.boardItems=[];redrawWhiteboard();toast("The host cleared the shared whiteboard.");return;}
}
async function makePeer(peerId,initiator){
 if(!peerId||peerId===state.participantId)return state.peers.get(peerId);
 if(state.peers.has(peerId))return state.peers.get(peerId);
 const pc=new RTCPeerConnection(rtcConfig);state.peers.set(peerId,pc);
 const participant=state.peerPresence.get(peerId);
 state.peerNames.set(peerId,participant?.name||"Guest");
 if(state.localStream){
  const screenTrack=state.screenSharing?state.screenStream?.getVideoTracks()[0]:null;
  const tracks=state.localStream.getTracks().filter(track=>track.kind!=="video"||!screenTrack).map(track=>({track,stream:state.localStream}));
  if(screenTrack)tracks.push({track:screenTrack,stream:state.screenStream});
  for(const {track,stream} of tracks){
   const sender=pc.addTrack(track,stream);
   if(track.kind==="video")await preferVideoResolution(sender);
  }
 }
 pc.onicecandidate=e=>{if(e.candidate)sendSignal({type:"ice",target:peerId,candidate:e.candidate});};
 pc.ontrack=e=>{
  let tile=$(`[data-peer="${CSS.escape(peerId)}"]`);if(!tile)tile=addVideoTile(peerId,state.peerNames.get(peerId)||"Guest",null,false);
  let stream=e.streams?.[0];
  if(!stream){stream=tile.querySelector("video").srcObject||new MediaStream();if(!stream.getTracks().some(track=>track.id===e.track.id))stream.addTrack(e.track);}
  if(tile.querySelector("video").srcObject!==stream)setVideoStream(tile.querySelector("video"),stream,tile.querySelector(".avatar-fallback"));
  if(e.track.kind==="audio")startSpeakerMeter(peerId,stream);
 };
 pc.onconnectionstatechange=()=>{
  const tile=$(`[data-peer="${CSS.escape(peerId)}"]`),status=tile?.querySelector(".tile-state");
  if(pc.connectionState==="connected"){
   tile?.classList.remove("peer-reconnecting");
   if(status){const presence=state.peerPresence.get(peerId)||{};status.textContent=`${presence.muted?"Mic off":"Mic on"} · ${presence.cameraOff?"Camera off":"Camera on"}${presence.presenting?" · Sharing":""}`;}
  }else if(pc.connectionState==="disconnected"||pc.connectionState==="failed"){
   tile?.classList.add("peer-reconnecting");if(status)status.textContent=pc.connectionState==="failed"?"Media connection failed · rejoin may be needed":"Media connection interrupted";
   if(pc.connectionState==="failed")toast("A peer connection failed. This server has no configured TURN relay; rejoining or a network with direct connectivity may be required.");
  }
 };
 if(initiator){try{const offer=await pc.createOffer();await pc.setLocalDescription(offer);sendSignal({type:"offer",target:peerId,description:pc.localDescription});}catch(e){console.error(e);}}
 renderPeople();return pc;
}
async function flushPendingIce(peerId,pc){
 for(const candidate of takePendingIceCandidates(state.pendingIce,peerId)){
  try{await pc.addIceCandidate(new RTCIceCandidate(candidate));}catch(error){console.warn("Queued ICE candidate ignored.",error);}
 }
}
function addVideoTile(id,name,stream,local){
 const old=$(`[data-peer="${CSS.escape(id)}"]`);if(old)old.remove();
 const tile=document.createElement("div");tile.className="video-tile";tile.dataset.peer=id;tile.dataset.name=name;tile.dataset.local=String(local);
 const video=document.createElement("video");video.autoplay=true;video.playsInline=true;if(local)video.muted=true;
 const fallback=document.createElement("div");fallback.className="avatar-fallback";fallback.textContent=(name||"G").trim().charAt(0).toUpperCase();
 const label=document.createElement("span");label.className="tile-name";label.textContent=name+(local?" (You)":"");
 const stateLabel=document.createElement("span");stateLabel.className="tile-state";stateLabel.textContent=local?`${state.muted?"Mic off":"Mic on"} · ${state.cameraOff?"Camera off":"Camera on"}`:"Connecting…";
 const pinButton=document.createElement("button");pinButton.className="tile-pin";pinButton.type="button";pinButton.textContent="Pin view";pinButton.setAttribute("aria-label",`Pin ${name||"participant"} in the meeting view`);pinButton.addEventListener("click",event=>{event.stopPropagation();state.pinnedParticipantId=state.pinnedParticipantId===id?null:id;applyPinnedParticipant();});
 const reaction=document.createElement("span");reaction.className="tile-reaction";reaction.hidden=true;reaction.setAttribute("aria-hidden","true");
 const caption=document.createElement("div");caption.className="caption-bubble";caption.hidden=true;
 tile.append(video,fallback,label,stateLabel,pinButton,reaction,caption);$("#videoGrid").append(tile);
 if(local){tile.classList.toggle("is-mirrored",state.mirrorSelf);tile.classList.toggle("self-hidden",state.selfHidden);}
 video.addEventListener("playing",()=>{fallback.style.display="none";});
 if(stream)setVideoStream(video,stream,fallback,local);
 return tile;
}
function applyPinnedParticipant(){
 $$(".video-tile").forEach(tile=>{const pinned=tile.dataset.peer===state.pinnedParticipantId;tile.classList.toggle("pinned",pinned);});
}
function showReaction(peerId,emoji){
 const tile=$(`[data-peer="${CSS.escape(peerId||"")}"]`);if(!tile)return;
 const reaction=tile.querySelector(".tile-reaction");reaction.textContent=emoji||"👍";reaction.hidden=false;
 window.clearTimeout(reaction._hideTimer);reaction._hideTimer=window.setTimeout(()=>{reaction.hidden=true;},1600);
}
function showCaption(peerId,name,text){
 const tile=$(`[data-peer="${CSS.escape(peerId||"")}"]`);if(!tile)return;
 const caption=tile.querySelector(".caption-bubble");caption.textContent=`${name||"Participant"}: ${text}`;caption.hidden=false;
 window.clearTimeout(state.captionTimers.get(peerId));
 state.captionTimers.set(peerId,window.setTimeout(()=>{caption.hidden=true;state.captionTimers.delete(peerId);},6000));
}
function setVideoStream(video,stream,fallback,notifyOnFailure=false){
 video.srcObject=stream;
 if(!stream?.getVideoTracks().length)return;
 video.play().then(()=>{fallback.style.display="none";}).catch(error=>{
  console.warn("Video preview could not start:",error);
  if(notifyOnFailure)toast("Camera is connected, but the preview could not play. Check browser playback permissions and retry the camera.");
 });
}
function removePeer(id){const pc=state.peers.get(id);if(pc){pc.close();state.peers.delete(id);}stopSpeakerMeter(id);clearPendingIceCandidates(state.pendingIce,id);state.peerNames.delete(id);state.peerPresence.delete(id);state.recordingPeers.delete(id);window.clearTimeout(state.captionTimers.get(id));state.captionTimers.delete(id);$(`[data-peer="${CSS.escape(id)}"]`)?.remove();renderPeople();updateMeetingStats();updateRecordingNotice();}
function renderPeople(){
 const self={id:state.participantId,name:state.displayName,local:true,isHost:state.isHost,muted:state.muted,cameraOff:state.cameraOff,raised:state.raisedHand};
 const entries=[self,...Array.from(state.peers.keys()).map(id=>({id,...(state.peerPresence.get(id)||{}),name:state.peerNames.get(id)||"Guest",local:false}))];
 $("#peopleList").innerHTML=entries.map(p=>`<div class="person-row"><span class="person-avatar">${escapeHtml((p.name||"G").charAt(0).toUpperCase())}</span><div>${escapeHtml(p.name||"Guest")}${p.local?" (You)":""}<small>${p.isHost?"Host":"Participant"} · ${p.muted?"Mic off":"Mic on"} · ${p.cameraOff?"Camera off":"Camera on"}</small></div>${p.raised?'<span class="person-presence person-raised" aria-label="Raised hand">✋</span>':""}<span class="person-presence">${p.presenting?"Sharing":"Connected"}</span></div>`).join("");
 updateMeetingStats();
}
$("#toggleMic").onclick=async()=>{if(!state.localStream?.getAudioTracks().length){await enableLocalMedia({audio:true});return;}state.muted=!state.muted;state.localStream.getAudioTracks().forEach(t=>t.enabled=!state.muted);updateLocalMediaControls();updateLocalState();};
$("#toggleCam").onclick=async()=>{if(!state.localStream?.getVideoTracks().length){await enableLocalMedia({video:true});return;}state.cameraOff=!state.cameraOff;state.localStream.getVideoTracks().forEach(t=>t.enabled=!state.cameraOff);updateLocalMediaControls();const tile=$(`[data-peer="${CSS.escape(state.participantId)}"]`);if(tile)tile.querySelector(".avatar-fallback").style.display=state.cameraOff?"grid":"none";updateLocalState();};
function updateLocalState(){
 const tile=$(`[data-peer="${CSS.escape(state.participantId)}"]`);
 if(tile){tile.querySelector(".tile-state").textContent=`${state.muted?"Mic off":"Mic on"} · ${state.cameraOff?"Camera off":"Camera on"}${state.screenSharing?" · Sharing":""}`;tile.querySelector(".avatar-fallback").style.display=state.cameraOff||!state.localStream?.getVideoTracks().length?"grid":"none";}
 if(state.localStream?.getAudioTracks().length&&!state.muted)startSpeakerMeter(state.participantId,state.localStream);else stopSpeakerMeter(state.participantId);
 sendSignal({type:"state",name:state.displayName,muted:state.muted,cameraOff:state.cameraOff,raised:state.raisedHand,presenting:state.screenSharing});
 renderPeople();
}
$("#shareScreen").onclick=async()=>{
 if(!navigator.mediaDevices?.getDisplayMedia){toast("Screen sharing is not supported in this browser.");return;}
 if(state.screenSharing){stopScreenShare();return;}
 try{const stream=await navigator.mediaDevices.getDisplayMedia({video:true,audio:true});state.screenStream=stream;state.screenSharing=true;
  const track=stream.getVideoTracks()[0];
  for(const pc of state.peers.values()){const sender=pc.getSenders().find(s=>s.track?.kind==="video");if(sender)await sender.replaceTrack(track);}
  const localTile=$(`[data-peer="${CSS.escape(state.participantId)}"]`);if(localTile){localTile.querySelector("video").srcObject=stream;localTile.querySelector(".avatar-fallback").style.display="none";localTile.querySelector(".tile-name").textContent=`${state.displayName} (Sharing screen)`;}
  $("#shareScreen").classList.add("active");$("#shareScreen").querySelector("small").textContent="Stop sharing";$("#shareScreen").title="Stop sharing";$("#shareScreen").setAttribute("aria-label","Stop sharing");track.addEventListener("ended",stopScreenShare);updateLocalState();announce("Screen sharing has started.");
 }catch(e){toast(e.name==="NotAllowedError"?"Screen sharing permission was cancelled.":`Screen share failed: ${e.message}`);}
};
async function stopScreenShare(){
 if(!state.screenSharing)return;state.screenSharing=false;
 state.screenStream?.getTracks().forEach(t=>t.stop());state.screenStream=null;
 const cameraTrack=state.localStream?.getVideoTracks()[0]||null;
 for(const pc of state.peers.values()){const sender=pc.getSenders().find(s=>s.track?.kind==="video");if(sender)try{await sender.replaceTrack(cameraTrack);}catch{}}
 const tile=$(`[data-peer="${CSS.escape(state.participantId)}"]`);if(tile){tile.querySelector("video").srcObject=state.localStream||null;tile.querySelector(".tile-name").textContent=`${state.displayName} (You)`;tile.querySelector(".avatar-fallback").style.display=state.cameraOff||!cameraTrack?"grid":"none";}
 $("#shareScreen").classList.remove("active");$("#shareScreen").querySelector("small").textContent="Share screen";$("#shareScreen").title="Share screen";$("#shareScreen").setAttribute("aria-label","Share screen");updateLocalState();announce("Screen sharing has stopped.");
}
$("#copyInvite").onclick=async()=>{try{await navigator.clipboard.writeText(`${inviteOrigin()}/?meeting=${state.meeting.code}`);toast("Invitation link copied.");}catch{toast(`Meeting code: ${state.meeting.code}`);}};
$("#chatForm").addEventListener("submit",e=>{e.preventDefault();const input=$("#chatInput"),message=input.value.trim();if(!message)return;const msg={type:"chat",name:state.displayName,message,time:new Date().toISOString()};appendChat(msg.name,msg.message,msg.time,true);sendSignal(msg);input.value="";});
function appendChat(name,message,time,own){
 const empty=$("#chatMessages .chat-empty");empty?.remove();const item=document.createElement("div");item.className="chat-message";item.classList.toggle("own-message",Boolean(own));
 const b=document.createElement("b");b.textContent=name;const t=document.createElement("span");t.className="message-time";t.textContent=new Date(time||Date.now()).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"});b.append(t);
 const body=document.createElement("div");body.textContent=message;item.append(b,body);$("#chatMessages").append(item);$("#chatMessages").scrollTop=$("#chatMessages").scrollHeight;
 if(!own&&$("#chatPanel").hidden){state.unreadMessages=(state.unreadMessages||0)+1;const badge=$("#chatUnread");badge.textContent=String(state.unreadMessages);badge.hidden=false;}
}
function switchPanel(name){
 $$(".panel-tab").forEach(button=>{const active=button.dataset.panel===name;button.classList.toggle("active",active);button.setAttribute("aria-selected",String(active));});
 ["chat","people","notes","polls"].forEach(panel=>$("#"+panel+"Panel").hidden=panel!==name);
 if(name==="chat"){state.unreadMessages=0;$("#chatUnread").hidden=true;}
 if(name==="polls")void loadPolls();
}
function syncPollPermissions(){$("#pollForm").hidden=!state.isHost;$("#pollHostNote").hidden=state.isHost;}
async function loadPolls(){
 if(!state.meeting)return;
 try{state.polls=await api(`/api/meetings/${state.meeting.code}/polls`);renderPolls();syncPollPermissions();}
 catch(error){$("#pollList").textContent=`Polls could not be loaded: ${error.message}`;}
}
function renderPolls(){
 const container=$("#pollList");container.replaceChildren();
 if(!state.polls?.length){const empty=document.createElement("p");empty.className="small-muted";empty.textContent="No polls have been started in this meeting.";container.append(empty);return;}
 for(const poll of state.polls){
  const card=document.createElement("article");card.className="poll-card";
  const heading=document.createElement("h4");heading.textContent=poll.question;card.append(heading);
  const total=poll.options.reduce((sum,option)=>sum+option.votes,0);
  poll.options.forEach((option,index)=>{
   const button=document.createElement("button");button.type="button";button.className="poll-option"+(poll.active&&!poll.hasVoted?" can-vote":"");button.disabled=!poll.active||poll.hasVoted;
   const label=document.createElement("span");label.textContent=option.text;
   const count=document.createElement("small");count.textContent=`${option.votes}${poll.active&&!poll.hasVoted?"":" · "+(total?Math.round(option.votes/total*100):0)+"%"}`;
   button.append(label,count);
   if(poll.active&&!poll.hasVoted)button.addEventListener("click",async()=>{
    button.disabled=true;
    try{await api(`/api/meetings/${state.meeting.code}/polls/${encodeURIComponent(poll.id)}/vote`,{method:"POST",body:JSON.stringify({optionIndex:index})});sendSignal({type:"poll-refresh"});await loadPolls();}
    catch(error){toast(error.message);await loadPolls();}
   });
   card.append(button);
  });
  const status=document.createElement("p");status.className="small-muted";status.textContent=poll.active?(poll.hasVoted?`Your response is recorded · ${total} response${total===1?"":"s"}`:`${total} response${total===1?"":"s"}`):`Poll ended · ${total} response${total===1?"":"s"}`;card.append(status);
  if(state.isHost&&poll.active){const end=document.createElement("button");end.type="button";end.className="btn btn-secondary full";end.textContent="End poll";end.addEventListener("click",async()=>{end.disabled=true;try{await api(`/api/meetings/${state.meeting.code}/polls/${encodeURIComponent(poll.id)}/end`,{method:"PATCH"});sendSignal({type:"poll-refresh"});await loadPolls();}catch(error){toast(error.message);end.disabled=false;}});card.append(end);}
  container.append(card);
 }
}
$("#addPollOption").onclick=()=>{
 const current=$$(".poll-option-input");if(current.length>=8){toast("Polls support up to eight options.");return;}
 const input=document.createElement("input");input.className="poll-option-input";input.maxLength=100;input.placeholder=`Option ${current.length+1}`;input.required=true;$("#addPollOption").before(input);input.focus();
};
$("#pollForm").addEventListener("submit",async event=>{
 event.preventDefault();const button=$("#pollForm button[type=submit]");button.disabled=true;
 try{await api(`/api/meetings/${state.meeting.code}/polls`,{method:"POST",body:JSON.stringify({question:$("#pollQuestion").value,options:$$(".poll-option-input").map(input=>input.value)})});event.currentTarget.reset();$("#pollForm").querySelectorAll(".poll-option-input").forEach((input,index)=>{if(index>1)input.remove();});sendSignal({type:"poll-refresh"});await loadPolls();toast("Poll started for this meeting.");}
 catch(error){toast(error.message);}
 finally{button.disabled=false;}
});
$$(".panel-tab").forEach(button=>button.addEventListener("click",()=>switchPanel(button.dataset.panel)));
let notesSaveTimer=null;
async function saveMeetingNotes(){
 const button=$("#saveNotes"),status=$("#notesSaveStatus");button.disabled=true;status.textContent="Saving notes...";
 try{await api(`/api/meetings/${state.meeting.code}/notes`,{method:"PUT",body:JSON.stringify({content:$("#meetingNotes").value})});state.notesDirty=false;status.textContent="Saved just now.";sendSignal({type:"notes-refresh"});return true;}
 catch(error){status.textContent=`Save failed: ${error.message}`;}
 finally{button.disabled=false;}
 return false;
}
$("#saveNotes").onclick=async()=>{window.clearTimeout(notesSaveTimer);if(await saveMeetingNotes())toast("Meeting notes saved.");};
$("#meetingNotes").addEventListener("input",()=>{state.notesDirty=true;window.clearTimeout(notesSaveTimer);$("#notesSaveStatus").textContent="Changes will save automatically.";notesSaveTimer=window.setTimeout(()=>{notesSaveTimer=null;void saveMeetingNotes();},900);});
$("#raiseHand").onclick=()=>{state.raisedHand=!state.raisedHand;$("#raiseHand").classList.toggle("active",state.raisedHand);$("#raiseHand").querySelector("small").textContent=state.raisedHand?"Lower hand":"Raise hand";updateLocalState();toast(state.raisedHand?"Hand raised.":"Hand lowered.");};
$("#focusMode").onclick=()=>{state.focus=!state.focus;meetingShell.classList.toggle("focus-active",state.focus);$("#focusMode").classList.toggle("active",state.focus);};
function setSidePanelVisible(visible){const panel=$("#sidePanel");panel.hidden=!visible;$("#toggleSide").querySelector("small").textContent=visible?"Hide panel":"Show panel";$("#toggleSide").setAttribute("aria-label",visible?"Hide collaboration panel":"Show collaboration panel");}
$("#toggleSide").onclick=()=>setSidePanelVisible($("#sidePanel").hidden);
$("#closeSidePanel").onclick=()=>setSidePanelVisible(false);
$("#copyRoomCode").onclick=async()=>{try{await navigator.clipboard.writeText(state.meeting.code);toast("Meeting code copied.");}catch{toast(`Meeting code: ${state.meeting.code}`);}};
$("#scheduleFollowup").onclick=()=>scheduleForm(`Follow-up: ${state.meeting.title}`,`Follow-up to meeting ${state.meeting.code}`);
function showAiUnavailable(feature){
 openModal(`<div class="section-kicker">${escapeHtml(feature.toUpperCase())}</div><h2 id="modalTitle">AI processing is not configured</h2><p>Meetflow has no transcription or AI provider configured for this room, so it will not invent a summary or action items. You can review the meeting's saved notes instead.</p><p>Notes are not sent to an AI service from this screen.</p><button class="btn btn-secondary" id="openMeetingNotes">Open meeting notes</button>`);
 $("#openMeetingNotes").onclick=()=>{closeModal();setSidePanelVisible(true);switchPanel("notes");$("#meetingNotes").focus();};
}
$("#openSummary").onclick=()=>showAiUnavailable("AI summary");
$("#openActionItems").onclick=()=>showAiUnavailable("Action items");
$("#moreOpenSummary").onclick=()=>{ $(".meeting-more").open=false;showAiUnavailable("AI summary");};
$("#moreOpenActionItems").onclick=()=>{ $(".meeting-more").open=false;showAiUnavailable("Action items");};
$("#moreScheduleFollowup").onclick=()=>{ $(".meeting-more").open=false;scheduleForm(`Follow-up: ${state.meeting.title}`,`Follow-up to meeting ${state.meeting.code}`);};
$("#toggleMirror").onclick=()=>{state.mirrorSelf=!state.mirrorSelf;const tile=$(`[data-peer="${CSS.escape(state.participantId)}"]`);tile?.classList.toggle("is-mirrored",state.mirrorSelf);$("#toggleMirror").textContent=state.mirrorSelf?"Stop mirroring self-view":"Mirror self-view";};
$("#toggleSelfView").onclick=()=>{state.selfHidden=!state.selfHidden;const tile=$(`[data-peer="${CSS.escape(state.participantId)}"]`);tile?.classList.toggle("self-hidden",state.selfHidden);$("#toggleSelfView").textContent=state.selfHidden?"Show self-view":"Hide self-view";};
$("#toggleLayout").onclick=()=>{
 if(state.pinnedParticipantId){state.pinnedParticipantId=null;$("#toggleLayout").textContent="Speaker focus";}
 else if(state.activeSpeakerId){state.pinnedParticipantId=state.activeSpeakerId;$("#toggleLayout").textContent="Grid view";}
 else{toast("No active speaker is detected yet. Pin a participant tile to focus it.");return;}
 applyPinnedParticipant();
};
$("#reactionsBtn").onclick=()=>{$("#reactionMenu").hidden=!$("#reactionMenu").hidden;};
$$("[data-reaction]").forEach(button=>button.addEventListener("click",()=>{const emoji=button.dataset.reaction;sendSignal({type:"reaction",emoji});showReaction(state.participantId,emoji);$("#reactionMenu").hidden=true;}));

const SpeechRecognition=window.SpeechRecognition||window.webkitSpeechRecognition;
$("#captionsBtn").onclick=()=>{
 if(state.recognition){state.recognition.stop();state.recognition=null;$("#captionsBtn").classList.remove("active");$("#captionsBtn").querySelector("small").textContent="Captions";$("#captionOverlay").hidden=true;toast("Live captions stopped.");return;}
 if(!SpeechRecognition){toast("Live captions are not supported in this browser.");return;}
 if(!window.confirm("Meetflow will use your browser's speech recognition. Recognized caption text is shared with people in this meeting and is not stored by Meetflow. Continue?"))return;
 try{
  const recognition=new SpeechRecognition();recognition.continuous=true;recognition.interimResults=true;recognition.lang=navigator.language||"en-US";
  recognition.onresult=event=>{let interim="";for(let i=event.resultIndex;i<event.results.length;i++){const text=event.results[i][0]?.transcript?.trim();if(!text)continue;if(event.results[i].isFinal){sendSignal({type:"caption",text});showCaption(state.participantId,state.displayName,text);}else interim=text;}$("#captionOverlay").textContent=interim?`Listening (${recognition.lang}): ${interim}`:`Live captions active (${recognition.lang})`;$("#captionOverlay").hidden=false;};
  recognition.onerror=event=>{toast(`Caption recognition stopped: ${event.error||"browser error"}.`);recognition.stop();state.recognition=null;$("#captionsBtn").classList.remove("active");$("#captionsBtn").querySelector("small").textContent="Captions";};
  recognition.onend=()=>{if(state.recognition===recognition){state.recognition=null;$("#captionsBtn").classList.remove("active");$("#captionsBtn").querySelector("small").textContent="Captions";}};
  recognition.start();state.recognition=recognition;$("#captionsBtn").classList.add("active");$("#captionsBtn").querySelector("small").textContent="Stop captions";toast(`Live captions on (${recognition.lang}).`);
 }catch(error){toast(`Could not start captions: ${error.message}`);}
};
function drawBoardItem(item){
 const canvas=state.boardCanvas,ctx=state.boardContext;if(!canvas||!ctx||!item)return;
 const rect=canvas.getBoundingClientRect(),width=rect.width,height=rect.height;
 ctx.save();ctx.strokeStyle=item.color||"#635bdb";ctx.fillStyle=item.color||"#635bdb";ctx.lineCap="round";ctx.lineJoin="round";
 if(item.kind==="text"){
  ctx.font=`${Math.max(14,Math.round(width/48))}px DM Sans, sans-serif`;ctx.fillText(item.text,item.x*width,item.y*height);
 }else if(Array.isArray(item.points)&&item.points.length){
  ctx.lineWidth=Math.max(1,Number(item.width)||3);ctx.beginPath();ctx.moveTo(item.points[0].x*width,item.points[0].y*height);
  for(const point of item.points.slice(1))ctx.lineTo(point.x*width,point.y*height);
  if(item.points.length===1){ctx.lineTo(item.points[0].x*width+.1,item.points[0].y*height+.1);}
  ctx.stroke();
 }
 ctx.restore();
}
function renderWhiteboardItem(item){drawBoardItem(item);}
function redrawWhiteboard(){
 const canvas=state.boardCanvas,ctx=state.boardContext;if(!canvas||!ctx)return;
 const rect=canvas.getBoundingClientRect();ctx.clearRect(0,0,rect.width,rect.height);for(const item of state.boardItems||[])drawBoardItem(item);
}
function openWhiteboard(){
 openModal(`<div class="section-kicker">LIVE COLLABORATION</div><h2 id="modalTitle">Meeting whiteboard</h2><p>Drawings sync while participants are connected and remain in memory for this live room only. They are not saved to the database.</p><div class="board-toolbar"><label for="boardTool">Tool</label><select id="boardTool"><option value="pen">Pen</option><option value="eraser">Eraser</option><option value="text">Text</option></select><label for="boardColor">Color</label><input id="boardColor" type="color" value="#635bdb"><label for="boardWidth">Width</label><input id="boardWidth" type="range" min="1" max="16" value="4"><button type="button" id="clearBoard" ${state.isHost?"":"disabled"}>Clear (host)</button><button type="button" id="exportBoard">Export PNG</button></div><canvas class="whiteboard-canvas" id="whiteboardCanvas" aria-label="Collaborative whiteboard drawing area"></canvas><p class="whiteboard-note" id="boardPermissionNote">${state.isHost?"The host can clear this room's whiteboard.":"Only the meeting host can clear the shared whiteboard."}</p>`);
 const canvas=$("#whiteboardCanvas");state.boardCanvas=canvas;state.boardContext=canvas.getContext("2d");state.boardItems??=[];
 const resize=()=>{const rect=canvas.getBoundingClientRect(),ratio=window.devicePixelRatio||1;canvas.width=Math.max(1,Math.round(rect.width*ratio));canvas.height=Math.max(1,Math.round(rect.height*ratio));state.boardContext.setTransform(ratio,0,0,ratio,0,0);redrawWhiteboard();};
 resize();state.boardResizeHandler=resize;window.addEventListener("resize",resize,{passive:true});
 const normalizedPoint=event=>{const rect=canvas.getBoundingClientRect();return{x:Math.max(0,Math.min(1,(event.clientX-rect.left)/rect.width)),y:Math.max(0,Math.min(1,(event.clientY-rect.top)/rect.height))};};
 let activeStroke=null;
 canvas.addEventListener("pointerdown",event=>{
  if($("#boardTool").value==="text"){
   const text=window.prompt("Text to add to the shared whiteboard:");if(!text?.trim())return;
   const point=normalizedPoint(event),item={kind:"text",...point,text:text.trim().slice(0,160),color:$("#boardColor").value};state.boardItems.push(item);drawBoardItem(item);sendSignal({type:"whiteboard-text",item});return;
  }
  canvas.setPointerCapture(event.pointerId);const point=normalizedPoint(event);activeStroke={color:$("#boardTool").value==="eraser"?"#ffffff":$("#boardColor").value,width:Number($("#boardWidth").value),points:[point]};
 });
 canvas.addEventListener("pointermove",event=>{
  if(!activeStroke)return;const point=normalizedPoint(event),last=activeStroke.points.at(-1);activeStroke.points.push(point);
  if(activeStroke.points.length>120){activeStroke.points=activeStroke.points.filter((_,index)=>index%2===0);}
  const rect=canvas.getBoundingClientRect(),ctx=state.boardContext;ctx.strokeStyle=activeStroke.color;ctx.lineWidth=activeStroke.width;ctx.lineCap="round";ctx.beginPath();ctx.moveTo(last.x*rect.width,last.y*rect.height);ctx.lineTo(point.x*rect.width,point.y*rect.height);ctx.stroke();
 });
 const finishStroke=()=>{if(!activeStroke)return;state.boardItems.push(activeStroke);if(state.boardItems.length>100)state.boardItems.shift();sendSignal({type:"whiteboard-stroke",stroke:activeStroke});activeStroke=null;};
 canvas.addEventListener("pointerup",finishStroke);canvas.addEventListener("pointercancel",finishStroke);
 $("#clearBoard").onclick=()=>{if(!state.isHost)return;if(!window.confirm("Clear the whiteboard for everyone in this meeting?"))return;state.boardItems=[];redrawWhiteboard();sendSignal({type:"whiteboard-clear"});};
 $("#exportBoard").onclick=()=>canvas.toBlob(blob=>{if(!blob){toast("Could not export the whiteboard.");return;}const url=URL.createObjectURL(blob),link=document.createElement("a");link.href=url;link.download=`meetflow-whiteboard-${state.meeting.code}.png`;link.click();URL.revokeObjectURL(url);},"image/png");
}
$("#whiteboardBtn").onclick=openWhiteboard;

function cleanupSettingsMedia(){
 window.clearInterval(state.settingsMeterTimer);state.settingsMeterTimer=null;
 try{state.settingsSource?.disconnect();state.settingsAnalyser?.disconnect();}catch{}
 state.settingsSource=null;state.settingsAnalyser=null;
 if(state.settingsStream){state.settingsStream.getTracks().forEach(track=>track.stop());state.settingsStream=null;}
 if(state.settingsAudioContext){void state.settingsAudioContext.close().catch(()=>{});state.settingsAudioContext=null;}
 if(state.boardResizeHandler){window.removeEventListener("resize",state.boardResizeHandler);state.boardResizeHandler=null;}
 state.boardCanvas=null;state.boardContext=null;
}
async function replaceMediaDevice(kind,deviceId){
 const selected=deviceId?{deviceId:{exact:deviceId}}:true;
 const constraints=kind==="audio"?{audio:selected,video:false}:{audio:false,video:selected};
 let incoming;
 try{incoming=await navigator.mediaDevices.getUserMedia(constraints);}catch(error){toast(`${kind==="audio"?"Microphone":"Camera"} could not be opened: ${error.message}`);return;}
 const track=incoming.getTracks()[0];if(!track)return;
 if(kind==="video")state.cameraOff=false;
 track.enabled=kind==="audio"?!state.muted:!state.cameraOff;
 const oldTracks=state.localStream?.getTracks()||[];
 for(const pc of state.peers.values()){
  const sender=pc.getSenders().find(item=>item.track?.kind===kind);
  if(sender)try{await sender.replaceTrack(track);}catch(error){console.warn(`Could not replace ${kind} sender track.`,error?.name||"Error");}
  else if(state.joined){pc.addTrack(track,new MediaStream([track]));void negotiatePeerMedia([...state.peers].find(([,candidate])=>candidate===pc)?.[0],pc);}
 }
 state.localStream=new MediaStream([...oldTracks.filter(item=>item.kind!==kind),track]);
 for(const old of oldTracks.filter(item=>item.kind===kind))old.stop();
 const tile=$(`[data-peer="${CSS.escape(state.participantId)}"]`);if(tile){tile.querySelector("video").srcObject=state.localStream;tile.querySelector(".avatar-fallback").style.display=state.cameraOff||!state.localStream.getVideoTracks().length?"grid":"none";}
 state.mediaReady=true;updateLocalMediaControls();updateLocalState();
 const preview=$("#settingsPreview");if(preview&&kind==="video")preview.srcObject=state.localStream;
}
async function populateDeviceOptions(){
 const selects=[["settingsMic","audioinput"],["settingsCamera","videoinput"],["settingsSpeaker","audiooutput"]];
 try{
  const devices=await navigator.mediaDevices.enumerateDevices();
  for(const [id,kind] of selects){const select=$("#"+id);select.replaceChildren();const matching=devices.filter(device=>device.kind===kind);const placeholder=document.createElement("option");placeholder.value="";placeholder.textContent=matching.some(item=>item.label)?"Choose a device":"Default device (labels appear after permission)";select.append(placeholder);
   matching.forEach((device,index)=>{const option=document.createElement("option");option.value=device.deviceId;option.textContent=device.label||`${kind==="audioinput"?"Microphone":kind==="videoinput"?"Camera":"Speaker"} ${index+1}`;select.append(option);});
  }
 }catch(error){toast(`Device list unavailable: ${error.message}`);}
}
async function openDeviceSettings(){
 openModal(`<div class="section-kicker">AUDIO AND VIDEO</div><h2 id="modalTitle">Device settings</h2><p>Choose devices for this meeting. Device preview stays in this browser.</p><div class="settings-grid"><video id="settingsPreview" autoplay playsinline muted></video><div class="form-field"><label for="settingsMic">Microphone</label><select id="settingsMic"></select><button type="button" class="btn btn-secondary" id="testMic">Test microphone</button><div class="settings-meter" aria-label="Microphone input level"><i id="settingsMicLevel"></i></div></div><div class="form-field"><label for="settingsCamera">Camera</label><select id="settingsCamera"></select><button type="button" class="btn btn-secondary" id="previewCamera">Preview camera</button></div><div class="form-field"><label for="settingsSpeaker">Speaker</label><select id="settingsSpeaker"></select><small>Speaker selection depends on browser support.</small></div></div>`);
 await populateDeviceOptions();
 const preview=$("#settingsPreview");if(state.localStream?.getVideoTracks().length)preview.srcObject=state.localStream;
 $("#settingsMic").onchange=event=>void replaceMediaDevice("audio",event.target.value);
 $("#settingsCamera").onchange=event=>void replaceMediaDevice("video",event.target.value);
 $("#settingsSpeaker").onchange=async event=>{
  if(typeof HTMLMediaElement.prototype.setSinkId!=="function"){toast("This browser does not support speaker selection.");return;}
  try{await Promise.all($$("#videoGrid video").map(video=>video.setSinkId(event.target.value)));toast("Speaker output updated.");}catch(error){toast(`Speaker could not be changed: ${error.message}`);}
 };
 $("#previewCamera").onclick=async()=>{
  try{if(!state.localStream?.getVideoTracks().length)await replaceMediaDevice("video",$("#settingsCamera").value);preview.srcObject=state.localStream||null;await preview.play();}
  catch(error){toast(`Camera preview unavailable: ${error.message}`);}
 };
 $("#testMic").onclick=async()=>{
  const button=$("#testMic");
  if(state.settingsSource){cleanupSettingsMedia();button.textContent="Test microphone";$("#settingsMicLevel").style.width="0";return;}
  try{
   let stream=state.localStream;
   if(!stream?.getAudioTracks().length||state.muted){state.settingsStream=await navigator.mediaDevices.getUserMedia({audio:$("#settingsMic").value?{deviceId:{exact:$("#settingsMic").value}}:true,video:false});stream=state.settingsStream;}
   state.settingsAudioContext=new AudioContext();state.settingsAnalyser=state.settingsAudioContext.createAnalyser();state.settingsAnalyser.fftSize=256;state.settingsSource=state.settingsAudioContext.createMediaStreamSource(stream);state.settingsSource.connect(state.settingsAnalyser);const data=new Uint8Array(state.settingsAnalyser.fftSize);button.textContent="Stop microphone test";
   state.settingsMeterTimer=window.setInterval(()=>{state.settingsAnalyser?.getByteTimeDomainData(data);let energy=0;for(const sample of data){const value=(sample-128)/128;energy+=value*value;}const level=Math.min(100,Math.round(Math.sqrt(energy/data.length)*350));$("#settingsMicLevel")?.style.setProperty("width",`${level}%`);},120);
  }catch(error){cleanupSettingsMedia();toast(`Microphone test unavailable: ${error.message}`);}
 };
}
$("#settingsBtn").onclick=()=>void openDeviceSettings();
$("#recordBtn").onclick=async()=>{
 if(state.recorder&&state.recorder.state==="recording"){state.recorder.stop();return;}
 let stream=state.screenSharing?state.screenStream:state.localStream;
 if(!stream){toast("Allow camera/microphone or start screen sharing before recording.");return;}
 const mimeTypes=["video/webm;codecs=vp9,opus","video/webm;codecs=vp8,opus","video/webm"];
 const mimeType=mimeTypes.find(t=>window.MediaRecorder&&MediaRecorder.isTypeSupported(t));
 if(!window.MediaRecorder||!mimeType){toast("Recording is not supported by this browser.");return;}
 try{
  const meetingCode=state.meeting.code;
  state.recordingChunks=[];state.recorder=new MediaRecorder(stream,{mimeType});
  state.recorder.ondataavailable=e=>{if(e.data&&e.data.size)state.recordingChunks.push(e.data);};
  state.recorder.onstop=()=>{window.clearInterval(state.recordingTimer);state.recordingTimer=null;const blob=new Blob(state.recordingChunks,{type:mimeType});const url=URL.createObjectURL(blob);const a=document.createElement("a");a.href=url;a.download=`meetflow-${meetingCode}-${Date.now()}.webm`;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);meetingShell.classList.remove("recording");$("#recordBtn").querySelector("small").textContent="Record";setControlIcon($("#recordBtn"),controlIcons.recording,"Start local recording");sendSignal({type:"recording",active:false});updateRecordingNotice();announce("Recording has stopped.");toast(`Recording downloaded (${(blob.size/1024/1024).toFixed(1)} MB). This is a local stream recording, not a composite of all participants.`);};
  if(!window.confirm("Start recording this browser's current camera or screen stream? The file stays on this device and does not include other participants' media. Ask everyone for consent first."))return;
  state.recordingStarted=Date.now();state.recorder.start(1000);state.recordingTimer=window.setInterval(updateRecordingNotice,1000);meetingShell.classList.add("recording");$("#recordBtn").querySelector("small").textContent="Stop recording";setControlIcon($("#recordBtn"),controlIcons.recordStop,"Stop local recording");sendSignal({type:"recording",active:true});updateRecordingNotice();announce("Recording has started.");toast("Local recording started. Participants were notified.");
 }catch(e){toast(`Could not start recording: ${e.message}`);}
};
$("#leaveMeeting").onclick=handleLeaveMeeting;
$("#closeMeetingEnded").onclick=navigateToMeetingsDashboard;
$("#backToMeetings").onclick=navigateToMeetingsDashboard;
meetingEndedDialog.addEventListener("cancel",event=>{event.preventDefault();navigateToMeetingsDashboard();});
function navigateToMeetingsDashboard(){
 state.intentionalDisconnect=true;state.joined=false;clearReconnectTimer();clearReconnectResetTimer();
 meetingShell.inert=true;
 // Keep the modal over the inert room until the dashboard document replaces this one.
 location.replace(new URL("/meetings",location.origin).href);
}
function handleLeaveMeeting(){
 if(state.ending||!state.meeting)return;
 if(!state.isHost){void leaveMeeting();return;}
 showHostLeaveMenu();
}
function showHostLeaveMenu(){
 if(!state.isHost||!state.meeting||state.ending)return;
 openModal(`<div class="section-kicker">MEETING EXIT</div><h2 id="modalTitle">Leave this meeting?</h2><p>Leave to disconnect only this session and keep the meeting open, or end the meeting for everyone.</p><div class="meeting-exit-options" role="group" aria-label="Meeting exit options"><button class="btn btn-secondary" id="leaveCurrentSession" type="button">Leave meeting</button><button class="btn btn-danger" id="openEndMeetingConfirmation" type="button">End meeting for everyone</button></div><button class="text-button meeting-exit-stay" id="stayInMeeting" type="button">Stay in meeting</button>`);
 $("#leaveMeeting")?.setAttribute("aria-expanded","true");
 $("#leaveCurrentSession").onclick=async event=>{
  const button=event.currentTarget;button.disabled=true;button.setAttribute("aria-busy","true");button.textContent="Leaving meeting…";
  closeModal();await leaveMeeting();
 };
 $("#openEndMeetingConfirmation").onclick=()=>{if(!state.isHost)return;closeModal();promptEndMeeting();};
 $("#stayInMeeting").onclick=closeModal;
}
function promptEndMeeting(){
 if(!state.isHost||!state.meeting||state.ending)return;
  openModal(`<div class="section-kicker">CLOSE MEETING</div><h2 id="modalTitle">End meeting for everyone?</h2><p>All participants will be disconnected and this meeting will be closed.</p><p class="end-meeting-error" id="endMeetingError" role="alert" hidden></p><div class="end-meeting-actions"><button class="btn btn-secondary" id="cancelEndMeeting" type="button">Cancel</button><button class="btn btn-danger" id="confirmEndMeeting" type="button">End meeting</button></div>`);
 $("#cancelEndMeeting").onclick=closeModal;
 $("#confirmEndMeeting").onclick=async()=>{
  const confirmButton=$("#confirmEndMeeting"),errorNode=$("#endMeetingError"),code=state.meeting?.code;
  if(!code||!state.isHost)return;
  confirmButton.disabled=true;confirmButton.textContent="Ending meeting…";errorNode.hidden=true;
  try{
   if(notesSaveTimer){window.clearTimeout(notesSaveTimer);notesSaveTimer=null;}
   if(state.notesDirty&&!await saveMeetingNotes())throw new Error("Your latest notes could not be saved. Try again before ending the meeting.");
   const result=await api(`/api/meetings/${code}/end`,{method:"POST"});
   closeModal();
   await finishMeetingEnded(result);
  }catch(error){
   try{
    await api(`/api/meetings/${code}`);
   }catch(statusError){
    if(statusError.code==="MEETING_ENDED"){
     closeModal();await finishMeetingEnded({reason:"host_ended"});return;
    }
   }
   if(errorNode.isConnected){errorNode.textContent=error.message;errorNode.hidden=false;}
   confirmButton.disabled=false;confirmButton.textContent="End meeting";
  }
 };
}
async function cleanupMeetingResources({notifyLeave=false,keepMeetingShellVisible=false}={}){
 if(state.cleanupPromise)return state.cleanupPromise;
 state.cleanupPromise=(async()=>{
  if(notesSaveTimer){window.clearTimeout(notesSaveTimer);notesSaveTimer=null;}
  const notesSave=state.notesDirty&&state.meeting?saveMeetingNotes():Promise.resolve(true);
  state.intentionalDisconnect=true;state.joined=false;
  clearReconnectTimer();clearReconnectResetTimer();
  if(state.recognition){try{state.recognition.stop();}catch{}state.recognition=null;}
  if(state.recorder&&state.recorder.state!=="inactive"){
   if(notifyLeave)sendSignal({type:"recording",active:false});
   try{state.recorder.stop();}catch{}
  }
  if(notifyLeave)sendSignal({type:"leave",name:state.displayName});
  for(const video of $$("#videoGrid video"))video.srcObject=null;
  for(const [peerId,pc] of state.peers){try{pc.close();}catch{}stopSpeakerMeter(peerId);}
  state.peers.clear();state.peerNames.clear();state.peerPresence.clear();state.pendingIce.clear();
  stopSpeakerMeter(state.participantId);
  for(const timeout of state.captionTimers.values())window.clearTimeout(timeout);state.captionTimers.clear();
  state.localStream?.getTracks().forEach(track=>track.stop());state.localStream=null;
  state.screenStream?.getTracks().forEach(track=>track.stop());state.screenStream=null;state.screenSharing=false;
  if(state.ws){const socket=state.ws;state.ws=null;try{socket.close();}catch{}}
  state.recordingPeers.clear();clearMeetingIntervals();
  if(state.audioContext){void state.audioContext.close().catch(()=>{});state.audioContext=null;}
   if(!keepMeetingShellVisible){meetingShell.hidden=true;document.body.style.overflow="";}
   meetingShell.classList.remove("focus-active","recording");backdrop.classList.remove("meeting-modal");
  state.isHost=false;state.participantId=null;state.meeting=null;
  try{await notesSave;}catch{}
 })();
 return state.cleanupPromise;
}
async function showMeetingEndedDialog(title,message){
 if(!backdrop.hidden)closeModal();
 const keepMeetingShellVisible=!meetingShell.hidden;
 if(keepMeetingShellVisible)meetingShell.inert=true;
 $("#meetingEndedTitle").textContent=title;
 $("#meetingEndedMessage").textContent=message;
 if(!meetingEndedDialog.open)meetingEndedDialog.showModal();
 document.body.style.overflow="hidden";
 requestAnimationFrame(()=>$("#closeMeetingEnded")?.focus());
 await cleanupMeetingResources({keepMeetingShellVisible});
}
async function finishMeetingEnded(event={}){
 if(state.ending)return;
 state.ending=true;
 await showMeetingEndedDialog("This meeting has ended","The host has ended the meeting for everyone.");
}
async function finishMeetingUnavailable(message="This meeting is no longer available."){
 if(state.ending)return;
 state.ending=true;
 await showMeetingEndedDialog("Meeting unavailable",message);
}
async function leaveMeeting(){
 if(state.ending)return;
 await cleanupMeetingResources({notifyLeave:true});
 if(state.ending)return;
 state.ending=false;state.cleanupPromise=null;toast("You left the meeting.");
 await loadMeetings();
}
window.addEventListener("beforeunload",()=>{state.intentionalDisconnect=true;state.joined=false;clearReconnectTimer();clearReconnectResetTimer();clearMeetingIntervals();state.localStream?.getTracks().forEach(t=>t.stop());state.screenStream?.getTracks().forEach(t=>t.stop());if(state.ws)state.ws.close();});
const urlMeeting=new URLSearchParams(location.search).get("meeting");
if(urlMeeting)joinForm(urlMeeting);
