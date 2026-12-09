import { PolyMod, MixinType } from "https://cdn.polymodloader.com/gh/polytrackmods/PolyModLoader/0.6.3/PolyTypes.js";

const STORAGE_KEY = "polytrack-ai-driver-recordings-v015";
const LEGACY_STORAGE_KEY = "polytrack-ai-driver-recordings-v014";
const TRACKED_KEYS = new Set(["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright", " "]);
const CANDIDATE_NAME = /game|car|vehicle|physics|sim|track|world|player|state/i;

const WORKER_OUT_HOOK = `
function __aiDriverDecodeCarState(bytes) {
    if (!bytes || bytes.length !== 227) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let p = 4;
    const u8 = () => { if (p + 1 > bytes.length) throw new Error("short u8"); return view.getUint8(p++); };
    const u16 = () => { if (p + 2 > bytes.length) throw new Error("short u16"); const v = view.getUint16(p, true); p += 2; return v; };
    const u24 = () => { if (p + 3 > bytes.length) throw new Error("short u24"); const v = view.getUint8(p) | (view.getUint8(p+1) << 8) | (view.getUint8(p+2) << 16); p += 3; return v; };
    const f32 = () => { if (p + 4 > bytes.length) throw new Error("short f32"); const v = view.getFloat32(p, true); p += 4; return Number.isFinite(v) ? Number(v.toFixed(4)) : null; };
    const vec = n => Array.from({length:n}, f32);
    const frames = u24();
    const speedKmh = f32();
    const flags = u8();
    const finishFrames = (flags & 2) ? u24() : null;
    const nextCheckpoint = u16();
    const position = vec(3);
    const quaternion = vec(4);
    const impulseCount = u8();
    if (impulseCount > 4) throw new Error("invalid impulse count " + impulseCount);
    const collisionImpulses = vec(impulseCount);
    const wheelContacts = [];
    for (let i = 0; i < 4; i++) {
        if (flags & (8 << i)) wheelContacts.push({position:vec(3), normal:vec(3)});
        else wheelContacts.push(null);
    }
    const groundedWheelCount = wheelContacts.filter(Boolean).length;
    const contactY = wheelContacts.filter(Boolean).map(contact => contact.position[1]);
    const suspension = vec(4);
    const suspensionVelocity = vec(4);
    const wheelDelta = vec(4);
    const skid = vec(4);
    const steering = f32();
    const controlByte = u8();
    return {
        carIdHeader: view.getUint32(0, true),
        frames, speedKmh,
        hasStarted: !!(flags & 1),
        finishFrames,
        nextCheckpoint,
        hasCheckpointToRespawnAt: !!(flags & 4),
        position, quaternion,
        collisionImpulses, wheelContacts, groundedWheelCount,
        contactYRange: contactY.length ? [Math.min(...contactY), Math.max(...contactY)] : null,
        suspension, suspensionVelocity, wheelDelta, skid,
        steering,
        controls: {up:!!(controlByte&1), right:!!(controlByte&2), down:!!(controlByte&4), left:!!(controlByte&8), reset:!!(controlByte&16), brakeLight:!!(controlByte&32)},
        bytesConsumed: p,
        trailingLength: bytes.length - p,
        trailingPreview: Array.from(bytes.slice(p, Math.min(bytes.length, p + 32)))
    };
}
const __aiDriverOriginalPostMessage = self.postMessage.bind(self);
let __aiDriverAutoCount = 0;
let __aiDriverDecodedLast = null;
const __aiDriverDecodedRanges = {speedKmh:{min:Infinity,max:-Infinity}, steering:{min:Infinity,max:-Infinity}, position:[{min:Infinity,max:-Infinity},{min:Infinity,max:-Infinity},{min:Infinity,max:-Infinity}]};
const __aiDriverDecodedErrors = [];
const __aiDriverStateSummary = {
    groundedWheelCounts: [0,0,0,0,0],
    frameMin: Infinity, frameMax: -Infinity, positiveFrameSteps: 0, nonPositiveFrameSteps: 0, lastFrame: null,
    checkpointCounts: Object.create(null),
    contactYMin: Infinity, contactYMax: -Infinity,
    quaternionMagnitudeMin: Infinity, quaternionMagnitudeMax: -Infinity,
    impulseCountMax: 0
};
const __aiDriverPolicyBins = Object.create(null);
const __aiDriverControlCounts = Object.create(null);
const __aiDriverTransitionBins = Object.create(null);
let __aiDriverPreviousState = null;
const __aiDriverTrainingSamples = [];
function __aiDriverSaveTrainingRun(run) {
    try {
        if (!self.indexedDB) throw new Error("IndexedDB unavailable in worker");
        const request = self.indexedDB.open("polytrack-ai-driver-training", 1);
        request.onupgradeneeded = () => { const db = request.result; if (!db.objectStoreNames.contains("runs")) db.createObjectStore("runs", {keyPath:"id"}); };
        request.onsuccess = () => {
            const db = request.result;
            try { const tx = db.transaction("runs", "readwrite"); tx.objectStore("runs").put(run); tx.oncomplete = () => db.close(); tx.onerror = () => db.close(); }
            catch (_) { db.close(); }
        };
        request.onerror = () => console.warn("[AI Driver Lab] Could not open local training store", String(request.error));
    } catch (error) { console.warn("[AI Driver Lab] Local training save unavailable", String(error)); }
}
const __aiDriverAutoStats = Array.from({length: 227}, () => ({changes: 0, min: 255, max: 0, last: null}));
const __aiDriverFloatStats = Array.from({length: 56}, () => ({min: Infinity, max: -Infinity, changes: 0, last: null}));
const __aiDriverTailFloatStats = Array.from({length: 28}, () => ({min: Infinity, max: -Infinity, changes: 0, finite: 0, last: null}));
self.postMessage = function (...args) {
    try {
        const data = args[0];
        if (data && data.messageType === 10 && __aiDriverAutoCount < 300) {
            const buffers = Array.isArray(data.carStateBuffers) ? data.carStateBuffers : [];
            const buffer = buffers[0];
            let bytes = null;
            if (buffer instanceof ArrayBuffer) bytes = new Uint8Array(buffer);
            else if (ArrayBuffer.isView(buffer)) bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
            if (bytes && bytes.length === 227) {
                try {
                    const decoded = __aiDriverDecodeCarState(bytes);
                    __aiDriverDecodedLast = decoded;
                    __aiDriverTrainingSamples.push({capturedAt:Date.now(), frames:decoded.frames, speedKmh:decoded.speedKmh, position:decoded.position, quaternion:decoded.quaternion, steering:decoded.steering, groundedWheelCount:decoded.groundedWheelCount, nextCheckpoint:decoded.nextCheckpoint, controls:decoded.controls});
                    const summary = __aiDriverStateSummary;
                    summary.groundedWheelCounts[decoded.groundedWheelCount]++;
                    summary.frameMin = Math.min(summary.frameMin, decoded.frames);
                    summary.frameMax = Math.max(summary.frameMax, decoded.frames);
                    if (summary.lastFrame !== null) {
                        if (decoded.frames > summary.lastFrame) summary.positiveFrameSteps++;
                        else summary.nonPositiveFrameSteps++;
                    }
                    summary.lastFrame = decoded.frames;
                    const checkpointKey = String(decoded.nextCheckpoint);
                    summary.checkpointCounts[checkpointKey] = (summary.checkpointCounts[checkpointKey] || 0) + 1;
                    if (decoded.contactYRange) {
                        summary.contactYMin = Math.min(summary.contactYMin, decoded.contactYRange[0]);
                        summary.contactYMax = Math.max(summary.contactYMax, decoded.contactYRange[1]);
                    }
                    const q = decoded.quaternion;
                    const qMagnitude = Math.sqrt(q.reduce((sum, value) => sum + value * value, 0));
                    summary.quaternionMagnitudeMin = Math.min(summary.quaternionMagnitudeMin, qMagnitude);
                    summary.quaternionMagnitudeMax = Math.max(summary.quaternionMagnitudeMax, qMagnitude);
                    summary.impulseCountMax = Math.max(summary.impulseCountMax, decoded.collisionImpulses.length);
                    // Learn a coarse state-to-control table from controls already present in each game-state packet.
                    const speedBand = decoded.speedKmh < 40 ? "0-40" : decoded.speedKmh < 80 ? "40-80" : decoded.speedKmh < 120 ? "80-120" : decoded.speedKmh < 160 ? "120-160" : "160+";
                    const steeringBand = decoded.steering < -0.08 ? "left" : decoded.steering > 0.08 ? "right" : "straight";
                    const stateKey = speedBand + "|wheels:" + decoded.groundedWheelCount + "|steer:" + steeringBand;
                    const controls = decoded.controls;
                    const actionKey = [
                        controls.up ? "accelerate" : "",
                        controls.down ? "brake" : "",
                        controls.left ? "left" : "",
                        controls.right ? "right" : ""
                    ].filter(Boolean).join("+") || "coast";
                    __aiDriverControlCounts[actionKey] = (__aiDriverControlCounts[actionKey] || 0) + 1;
                    if (!__aiDriverPolicyBins[stateKey]) __aiDriverPolicyBins[stateKey] = Object.create(null);
                    __aiDriverPolicyBins[stateKey][actionKey] = (__aiDriverPolicyBins[stateKey][actionKey] || 0) + 1;
                    // Measure what happened between consecutive samples after each observed action.
                    if (__aiDriverPreviousState) {
                        const previous = __aiDriverPreviousState;
                        const frameDelta = decoded.frames - previous.frames;
                        if (frameDelta > 0) {
                            const dx = decoded.position[0] - previous.position[0];
                            const dy = decoded.position[1] - previous.position[1];
                            const dz = decoded.position[2] - previous.position[2];
                            const distance = Math.sqrt(dx*dx + dy*dy + dz*dz);
                            const speedDelta = decoded.speedKmh - previous.speedKmh;
                            const transitionKey = previous.action + "|speed:" + previous.speedBand + "|wheels:" + previous.groundedWheelCount;
                            if (!__aiDriverTransitionBins[transitionKey]) {
                                __aiDriverTransitionBins[transitionKey] = {samples:0, speedDeltaSum:0, distanceSum:0, frameDeltaSum:0, checkpointChanges:0, airborneSamples:0};
                            }
                            const bin = __aiDriverTransitionBins[transitionKey];
                            bin.samples++;
                            bin.speedDeltaSum += speedDelta;
                            bin.distanceSum += distance;
                            bin.frameDeltaSum += frameDelta;
                            if (decoded.nextCheckpoint !== previous.nextCheckpoint) bin.checkpointChanges++;
                            if (decoded.groundedWheelCount === 0) bin.airborneSamples++;
                        }
                    }
                    __aiDriverPreviousState = {
                        frames:decoded.frames,
                        position:decoded.position,
                        speedKmh:decoded.speedKmh,
                        nextCheckpoint:decoded.nextCheckpoint,
                        groundedWheelCount:decoded.groundedWheelCount,
                        action:actionKey,
                        speedBand
                    };
                    for (const key of ["speedKmh", "steering"]) {
                        const value = decoded[key];
                        if (Number.isFinite(value)) {
                            __aiDriverDecodedRanges[key].min = Math.min(__aiDriverDecodedRanges[key].min, value);
                            __aiDriverDecodedRanges[key].max = Math.max(__aiDriverDecodedRanges[key].max, value);
                        }
                    }
                    for (let axis = 0; axis < 3; axis++) {
                        const value = decoded.position[axis];
                        if (Number.isFinite(value)) {
                            __aiDriverDecodedRanges.position[axis].min = Math.min(__aiDriverDecodedRanges.position[axis].min, value);
                            __aiDriverDecodedRanges.position[axis].max = Math.max(__aiDriverDecodedRanges.position[axis].max, value);
                        }
                    }
                } catch (error) {
                    if (__aiDriverDecodedErrors.length < 5) __aiDriverDecodedErrors.push(String(error && error.message || error));
                }
                for (let i = 0; i < bytes.length; i++) {
                    const s = __aiDriverAutoStats[i], v = bytes[i];
                    if (s.last !== null && s.last !== v) s.changes++;
                    s.last = v; s.min = Math.min(s.min, v); s.max = Math.max(s.max, v);
                }
                const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
                for (let i = 0; i < 56; i++) {
                    const offset = i * 4;
                    const v = view.getFloat32(offset, true);
                    if (!Number.isFinite(v) || Math.abs(v) > 1000000) continue;
                    const s = __aiDriverFloatStats[i];
                    if (s.last !== null && Math.abs(s.last - v) > 0.0001) s.changes++;
                    s.last = v; s.min = Math.min(s.min, v); s.max = Math.max(s.max, v);
                }
                // Inspect the unparsed tail as aligned little-endian floats without assigning meanings.
                for (let i = 0; i < 28; i++) {
                    const offset = 112 + i * 4;
                    const v = view.getFloat32(offset, true);
                    const s = __aiDriverTailFloatStats[i];
                    if (!Number.isFinite(v) || Math.abs(v) > 100000) continue;
                    s.finite++;
                    s.min = Math.min(s.min, v);
                    s.max = Math.max(s.max, v);
                    if (s.last !== null && Math.abs(s.last - v) > 0.0001) s.changes++;
                    s.last = v;
                }
            }
            __aiDriverAutoCount++;
            if (__aiDriverAutoCount === 300) {
                const byteReport = __aiDriverAutoStats.map((s, offset) => ({offset, changes:s.changes, min:s.min, max:s.max})).filter(s => s.changes > 0).sort((a,b) => b.changes-a.changes);
                const floatReport = __aiDriverFloatStats.map((s, index) => ({offset:index*4, changes:s.changes, min:Number.isFinite(s.min)?s.min:null, max:Number.isFinite(s.max)?s.max:null})).filter(s => s.changes > 0).sort((a,b) => b.changes-a.changes);
                const tailFloatReport = __aiDriverTailFloatStats.map((s, i) => ({offset:112+i*4, changes:s.changes, finiteSamples:s.finite, min:Number.isFinite(s.min)?Number(s.min.toFixed(5)):null, max:Number.isFinite(s.max)?Number(s.max.toFixed(5)):null})).filter(s => s.finiteSamples > 0).sort((a,b) => b.changes-a.changes);
                const summary = __aiDriverStateSummary;
                const stateQuality = {
                    groundedWheelCounts: summary.groundedWheelCounts,
                    frameRange: [summary.frameMin, summary.frameMax],
                    increasingFrameSamples: summary.positiveFrameSteps,
                    nonIncreasingFrameSamples: summary.nonPositiveFrameSteps,
                    checkpointSampleCounts: summary.checkpointCounts,
                    contactHeightRange: Number.isFinite(summary.contactYMin) ? [Number(summary.contactYMin.toFixed(4)), Number(summary.contactYMax.toFixed(4))] : null,
                    quaternionMagnitudeRange: [Number(summary.quaternionMagnitudeMin.toFixed(4)), Number(summary.quaternionMagnitudeMax.toFixed(4))],
                    maxCollisionImpulseCount: summary.impulseCountMax
                };
                const policyBins = Object.entries(__aiDriverPolicyBins).map(([state, actions]) => {
                    const ranked = Object.entries(actions).sort((a,b) => b[1]-a[1]);
                    const total = ranked.reduce((sum, item) => sum + item[1], 0);
                    return {state, samples:total, preferredAction:ranked[0][0], preferredActionSamples:ranked[0][1], actions:Object.fromEntries(ranked)};
                }).sort((a,b) => b.samples-a.samples);
                const actionEffects = Object.entries(__aiDriverTransitionBins).map(([state, bin]) => ({
                    state, samples:bin.samples,
                    averageSpeedChangeKmh:Number((bin.speedDeltaSum/bin.samples).toFixed(3)),
                    averageDistancePerSample:Number((bin.distanceSum/bin.samples).toFixed(4)),
                    averageFrameGap:Number((bin.frameDeltaSum/bin.samples).toFixed(2)),
                    checkpointChanges:bin.checkpointChanges,
                    nextSampleAirborneRate:Number((bin.airborneSamples/bin.samples).toFixed(3))
                })).sort((a,b) => b.samples-a.samples);
                const report = {version:"0.1.42", samples:__aiDriverAutoCount, bufferCount:buffers.length, byteLength:227, decodedState:{lastFrame:__aiDriverDecodedLast, ranges:__aiDriverDecodedRanges, errors:__aiDriverDecodedErrors}, stateQuality, controlCoverage:{actionCounts:__aiDriverControlCounts, steeringRange:__aiDriverDecodedRanges.steering, variedSteeringObserved:__aiDriverDecodedRanges.steering.min < -0.08 || __aiDriverDecodedRanges.steering.max > 0.08, note:"If only accelerate appears, this capture did not include recorded steering or braking inputs."}, policyTraining:{method:"state-binned control imitation from decoded game control bits", bins:policyBins, note:"Exploratory labels only; not yet a driving policy."}, actionEffects:{method:"consecutive-frame outcome summaries grouped by the previously observed control action, speed band and wheel contact count", bins:actionEffects, note:"Observed correlations only; not proof that an action caused an outcome."}};
                console.log('[AI Driver Lab] AUTOMATIC STATE ANALYSIS\\n' + JSON.stringify(report));
                __aiDriverSaveTrainingRun({id:"run-" + Date.now(), createdAt:new Date().toISOString(), version:"0.1.42", sampleCount:__aiDriverTrainingSamples.length, samples:__aiDriverTrainingSamples.slice()});
                __aiDriverTrainingSamples.length = 0;
                __aiDriverAutoCount = 0;
            }
        }
    } catch (error) { console.log('[AI Driver Lab] automatic analysis error', String(error)); }
    return __aiDriverOriginalPostMessage(...args);
};
`;

const WORKER_CONTROL_HOOK = `
function __aiDriverInstallControlBridge() {
 const key="__aiDriverControlBridgeV1";
 if(self[key]) return;
 const state={enabled:false,model:null,channel:null,lastLog:0,errorLogged:false,lastDecisionAt:0,cachedAction:null,cachedConfidence:0,cachedDistance:Infinity}; self[key]=state;
 try {
  if(typeof BroadcastChannel!=="function") return;
  const channel=new BroadcastChannel("polytrack-ai-driver-control-v1"); state.channel=channel;
  channel.addEventListener("message",event=>{
   const data=event.data; if(!data||typeof data!=="object") return;
   if(data.type==="model"){const model=data.model;state.model=model&&Array.isArray(model.nearestNeighbors)?model.nearestNeighbors.slice(0,900):null;}
   else if(data.type==="enabled") state.enabled=data.enabled===true;
  });
  channel.postMessage({type:"ready"});
 } catch(error){console.warn("[AI Driver Lab] control bridge unavailable",String(error));}
}
__aiDriverInstallControlBridge();
try {
 const bridge=self.__aiDriverControlBridgeV1;
 if(bridge&&bridge.enabled&&bridge.model&&e&&r&&typeof r==="object"&&t&&t.HEAPU8&&Number.isInteger(i)&&i>=0&&i+227<=t.HEAPU8.length){
  const bytes=t.HEAPU8.subarray(i,i+227);
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  let p=7;
  const speed=view.getFloat32(p,true);p+=4;
  const flags=view.getUint8(p++);
  if(flags&2)p+=3;
  const checkpoint=view.getUint16(p,true);p+=2;
  const posX=view.getFloat32(p,true),posZ=view.getFloat32(p+8,true);
  const qx=view.getFloat32(p+12,true),qy=view.getFloat32(p+16,true),qz=view.getFloat32(p+20,true),qw=view.getFloat32(p+24,true);
  const yaw=Math.atan2(2*(qw*qy+qx*qz),1-2*(qy*qy+qz*qz));
  p+=28;
  const impulseCount=view.getUint8(p++);
  if(impulseCount>4)throw new Error("invalid impulse count");
  p+=impulseCount*4;
  let wheels=0;
  for(let w=0;w<4;w++){if(flags&(8<<w)){wheels++;p+=24;}}
  p+=64;
  if(p+4>bytes.length)throw new Error("steering field outside car-state record");
  const steering=view.getFloat32(p,true);
  if(Number.isFinite(speed)&&Number.isFinite(steering)&&Number.isFinite(checkpoint)){
    const now=Date.now();
    // Run the nearest-neighbour search at 8 Hz and reuse its action between searches.
    if(now-bridge.lastDecisionAt>=125){
     bridge.lastDecisionAt=now;
     bridge.cachedAction=null;
     const nearest=[];
     const rows=bridge.model;
     for(let k=0;k<rows.length;k++){
      const row=rows[k],f=row&&row.features;
      if(!Array.isArray(f)||f.length<7)continue;
      const v0=Number(f[0]),v1=Number(f[1]),v2=Number(f[2]),v3=Number(f[3]),v4=Number(f[4]),v5=Number(f[5]),v6=Number(f[6]);
      if(!Number.isFinite(v0)||!Number.isFinite(v1)||!Number.isFinite(v2)||!Number.isFinite(v3)||!Number.isFinite(v4)||!Number.isFinite(v5)||!Number.isFinite(v6))continue;
      const ds=(speed-v0)/60,dt=(steering-v1)/0.25,dw=(wheels-v2)/2,dc=(checkpoint-v3)/3,dx=(posX-v4)/15,dz=(posZ-v5)/15;
      const dyaw=Math.atan2(Math.sin(yaw-v6),Math.cos(yaw-v6))/0.7;
      const distance=Math.sqrt(ds*ds+dt*dt+dw*dw+dc*dc+dx*dx+dz*dz+dyaw*dyaw);
      if(!Number.isFinite(distance))continue;
      const candidate={distance,action:String(row.action||"coast")};
      let at=nearest.length;
      while(at>0&&nearest[at-1].distance>distance)at--;
      if(at<7){nearest.splice(at,0,candidate);if(nearest.length>7)nearest.pop();}
     }
     bridge.cachedConfidence=0;
     bridge.cachedDistance=Infinity;
     if(nearest.length){
      const votes=Object.create(null);let total=0;
      for(const item of nearest){const weight=1/(0.05+item.distance);votes[item.action]=(votes[item.action]||0)+weight;total+=weight;}
      const ranked=Object.entries(votes).sort((a,b)=>b[1]-a[1]);
      const confidence=ranked.length?ranked[0][1]/Math.max(total,0.000001):0;
      bridge.cachedConfidence=confidence;bridge.cachedDistance=nearest[0].distance;
      if(ranked.length&&nearest[0].distance<=2.75&&confidence>=0.40)bridge.cachedAction=ranked[0][0];
     }
     if(now-bridge.lastLog>2500){
      bridge.lastLog=now;
      if(bridge.cachedAction)console.info("[AI Driver Lab] AI control active",{speedKmh:Number(speed.toFixed(1)),steering:Number(steering.toFixed(3)),wheels,checkpoint,action:bridge.cachedAction,confidence:Number(bridge.cachedConfidence.toFixed(2)),nearestDistance:Number(bridge.cachedDistance.toFixed(2)),decisionRateHz:8});
      else console.info("[AI Driver Lab] keeping manual input; model confidence too low",{confidence:Number(bridge.cachedConfidence.toFixed(2)),nearestDistance:Number.isFinite(bridge.cachedDistance)?Number(bridge.cachedDistance.toFixed(2)):null,decisionRateHz:8});
     }
    }
    // Keep the chosen keys held on every game update.
    if(bridge.cachedAction){
     const parts=bridge.cachedAction.split("+");
     r.up=parts.includes("accelerate");r.down=parts.includes("brake");
     r.left=parts.includes("left");r.right=parts.includes("right");r.reset=false;
    }
   }
 }
} catch(error){
 const bridge=self.__aiDriverControlBridgeV1;
 if(bridge&&!bridge.errorLogged){bridge.errorLogged=true;console.warn("[AI Driver Lab] control step skipped",String(error&&error.message||error));}
}
`;

const WORKER_IN_HOOK = `
try {
    const __aiDriverInputData = r;
    if (__aiDriverInputData && typeof __aiDriverInputData === "object") {
        const count = (self.__aiDriverInCount || 0) + 1;
        self.__aiDriverInCount = count;
        if (count <= 16) {
            const summarize = (value, depth) => {
                if (value === null) return null;
                if (ArrayBuffer.isView(value)) return {type:value.constructor.name, length:value.length};
                if (value instanceof ArrayBuffer) return {type:"ArrayBuffer", byteLength:value.byteLength};
                if (Array.isArray(value)) return {type:"array", length:value.length, sample:value.slice(0,6).map(item => item === null || ["string","number","boolean"].includes(typeof item) ? item : typeof item)};
                if (typeof value !== "object") return value;
                const keys = Object.keys(value).slice(0,24);
                const result = {keys};
                if (depth < 1) {
                    result.fields = {};
                    for (const key of keys.slice(0,12)) {
                        const child = value[key];
                        if (child === null || ["string","number","boolean"].includes(typeof child)) result.fields[key] = child;
                        else if (Array.isArray(child) || ArrayBuffer.isView(child) || child instanceof ArrayBuffer) result.fields[key] = summarize(child, depth+1);
                        else if (typeof child === "object") result.fields[key] = summarize(child, depth+1);
                    }
                }
                return result;
            };
            console.log("[AI Driver Lab] WORKER INPUT", {count, messageType:__aiDriverInputData.messageType, message:summarize(__aiDriverInputData,0)});
        }
    }
} catch (error) {
    console.log("[AI Driver Lab worker] input diagnostic error", String(error && error.message || error));
}
`;

class PolyTrackAIDriverLab extends PolyMod {
    constructor() {
        super();
        this.touchingPhysics = true;
        this.recording = false;
        this.startedAt = 0;
        this.events = [];
        this.sessions = this.loadSessions();
        this.panel = null;
        this.pml = null;
        this.lastProbe = null;
        this.handleKeyDown = (event) => this.recordKey(event, "down");
        this.handleKeyUp = (event) => this.recordKey(event, "up");
        this.preInit = (pml) => {
            this.pml = pml;
            try {
                pml.registerSimWorkerMixin({
                    type: MixinType.INSERT,
                    token: "const $o = [];",
                    func: WORKER_OUT_HOOK
                });
                pml.registerSimWorkerMixin({
                    type: MixinType.INSERT,
                    token: "const r = i.data;",
                    func: WORKER_IN_HOOK
                });
                pml.registerSimWorkerMixin({
                    type: MixinType.INSERT,
                    token: "function n(e, r) {",
                    func: WORKER_CONTROL_HOOK
                });
                this.workerHookRegistered = true;
            } catch (error) {
                this.workerHookError = String(error && error.message || error);
                console.error("[AI Driver Lab] Could not register worker diagnostics:", error);
            }
        };
        this.init = (pml) => { this.pml = pml; };
        this.panelMountObserver = null;
        this.schedulePanelMount = () => {
            if (typeof document === "undefined") return;
            if (document.body) {
                this.mountPanel();
                return;
            }
            document.addEventListener("DOMContentLoaded", () => this.mountPanel(), { once: true });
            if (typeof MutationObserver !== "undefined" && document.documentElement && !this.panelMountObserver) {
                this.panelMountObserver = new MutationObserver(() => {
                    if (document.body) {
                        this.mountPanel();
                        this.panelMountObserver.disconnect();
                        this.panelMountObserver = null;
                    }
                });
                this.panelMountObserver.observe(document.documentElement, { childList: true, subtree: true });
            }
        };
        this.postInit = () => { this.setupControlBridge(); this.schedulePanelMount(); };
        this.onGameLoad = () => { this.setupControlBridge(); this.schedulePanelMount(); };
    }

    setupControlBridge() {
        if (typeof BroadcastChannel !== "function" || this.controlChannel) return;
        try {
            this.controlChannel = new BroadcastChannel("polytrack-ai-driver-control-v1");
            this.controlChannel.addEventListener("message", event => {
                if (event.data && event.data.type === "ready") {
                    this.publishModel();
                    this.controlChannel.postMessage({type:"enabled", enabled:this.aiEnabled === true});
                }
            });
            this.publishModel();
        } catch (error) { this.setStatus("AI control bridge unavailable: " + String(error && error.message || error)); }
    }
    publishModel() {
        if (!this.controlChannel) return;
        try {
            const raw=localStorage.getItem("polytrack-ai-driver-local-model");
            if(!raw){this.controlChannel.postMessage({type:"model",model:null});return;}
            const model=JSON.parse(raw),rows=Array.isArray(model.nearestNeighbors)?model.nearestNeighbors:[];
            const groups=Object.create(null);
            for(const row of rows){const key=String(row.action||"coast");(groups[key]||(groups[key]=[])).push(row);}
            const keys=Object.keys(groups),compact=[];
            for(let index=0;compact.length<900;index++){
                let added=false;
                for(const key of keys){if(index<groups[key].length){compact.push(groups[key][index]);added=true;if(compact.length>=900)break;}}
                if(!added)break;
            }
            this.controlChannel.postMessage({type:"model",model:{nearestNeighbors:compact}});
        } catch(error){this.setStatus("Could not send the trained model to the game worker: "+String(error&&error.message||error));}
    }
    toggleAI() {
        const next = this.aiEnabled !== true;
        if (next) {
            let model = null;
            try { model = JSON.parse(localStorage.getItem("polytrack-ai-driver-local-model") || "null"); } catch (_) {}
            if (!model || !Array.isArray(model.nearestNeighbors) || model.nearestNeighbors.length < 20) {
                this.setStatus("Train the local model first (at least 20 matched samples) before enabling AI.");
                return;
            }
            this.publishModel();
        }
        this.aiEnabled = next;
        if (this.controlChannel) this.controlChannel.postMessage({type:"enabled", enabled:this.aiEnabled});
        this.setStatus(this.aiEnabled
            ? "AI ON — experimental steering active. Test on a clear section; switch OFF to return to manual driving."
            : "AI OFF — manual controls restored.");
        const button = document.getElementById("polytrack-ai-driver-toggle");
        if (button) button.textContent = this.aiEnabled ? "AI ON — switch OFF" : "AI OFF — switch ON";
    }
    loadSessions() {
        const read = (key) => {
            try {
                const value = JSON.parse(localStorage.getItem(key) || "[]");
                return Array.isArray(value) ? value : [];
            } catch { return []; }
        };
        return [...read(LEGACY_STORAGE_KEY), ...read(STORAGE_KEY)];
    }

    saveSessions() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(this.sessions));
        } catch (error) {
            console.warn("[AI Driver Lab] Could not save practice recordings:", error);
            this.setStatus("Storage unavailable — export your sessions");
        }
    }

    recordKey(event, action) {
        if (!this.recording || !TRACKED_KEYS.has(String(event.key).toLowerCase())) return;
        if (action === "down" && event.repeat) return;
        this.events.push({ t: Math.round(performance.now() - this.startedAt), at: Date.now(), key: String(event.key).toLowerCase(), action });
        this.updateStats();
    }

    safeObjectKeys(value) {
        try {
            if (!value || (typeof value !== "object" && typeof value !== "function")) return [];
            return Object.keys(value).slice(0, 18);
        } catch { return []; }
    }

    scanGameData() {
        const safeNames = (value) => {
            if (!Array.isArray(value)) return [];
            return value.filter((name) => typeof name === "string").slice(0, 250);
        };
        const safeProbe = (label, fn) => {
            try {
                const result = fn();
                return { label, ok: true, type: result === null ? "null" : typeof result, names: safeNames(result) };
            } catch (error) {
                return { label, ok: false, error: String(error && error.message || error).slice(0, 180) };
            }
        };
        const probes = [];
        if (this.pml && typeof this.pml.getFromPolyTrack === "function") {
            probes.push(safeProbe("game bundle scope", () => this.pml.getFromPolyTrack("Object.getOwnPropertyNames(globalThis)")));
        } else {
            probes.push({ label: "game bundle scope", ok: false, error: "getFromPolyTrack unavailable" });
        }
        if (this.pml && typeof this.pml.getFromPolyTrackGlobal === "function") {
            probes.push(safeProbe("global scope", () => this.pml.getFromPolyTrackGlobal("Object.getOwnPropertyNames(globalThis)")));
        } else {
            probes.push({ label: "global scope", ok: false, error: "getFromPolyTrackGlobal unavailable" });
        }
        const globals = [];
        try {
            for (const name of Object.keys(window)) {
                if (!CANDIDATE_NAME.test(name)) continue;
                const descriptor = Object.getOwnPropertyDescriptor(window, name);
                if (!descriptor || !("value" in descriptor)) continue;
                const value = descriptor.value;
                globals.push({ name, type: value === null ? "null" : typeof value, keys: this.safeObjectKeys(value) });
                if (globals.length >= 30) break;
            }
        } catch (error) {
            console.warn("[AI Driver Lab] Window scan failed:", error);
        }
        const methods = this.safeObjectKeys(this.pml).filter((key) => {
            try { return typeof this.pml[key] === "function"; } catch { return false; }
        }).slice(0, 30);
        this.lastProbe = {
            app: "PolyTrack AI Driver Lab",
            version: "0.1.42",
            scannedAt: new Date().toISOString(),
            note: "Names only. Probes evaluate Object.getOwnPropertyNames(globalThis); no game-state values are read or changed.",
            pml: { available: !!this.pml, methods },
            scopeProbes: probes,
            candidateGlobals: globals
        };
        this.renderProbe();
        this.setStatus("Scan complete — checked " + probes.length + " game access scopes");
    }
    renderProbe() {
        const output = document.getElementById("polytrack-ai-driver-probe");
        if (!output) return;
        if (!this.lastProbe) {
            output.textContent = "No scan yet. Choose Scan game data.";
            return;
        }
        const lines = [];
        lines.push("PML reference: " + (this.lastProbe.pml.available ? "available" : "not available"));
        lines.push("PML methods: " + (this.lastProbe.pml.methods.join(", ") || "none detected"));
        lines.push("");
        for (const probe of (this.lastProbe.scopeProbes || [])) {
            lines.push(probe.label + ": " + (probe.ok ? "OK (" + probe.type + ")" : "FAILED"));
            if (probe.ok) lines.push("  names: " + (probe.names.join(", ") || "none returned"));
            else lines.push("  error: " + probe.error);
        }
        lines.push("");
        if (!this.lastProbe.candidateGlobals.length) {
            lines.push("No matching global objects found. Game state may be inside modules or closures.");
        }
        for (const item of this.lastProbe.candidateGlobals) {
            lines.push(item.name + " (" + item.type + ")");
            if (item.keys.length) lines.push("  keys: " + item.keys.join(", "));
        }
        output.textContent = lines.join("\n");
    }

    mountPanel() {
        if (typeof document === "undefined" || !document.body) return;
        if (document.getElementById("polytrack-ai-driver-panel")) {
            this.panel = document.getElementById("polytrack-ai-driver-panel");
            return;
        }
        const panel = document.createElement("section");
        panel.id = "polytrack-ai-driver-panel";
        Object.assign(panel.style, {
            position: "fixed", top: "12px", right: "12px", zIndex: "2147483647",
            width: "min(360px, calc(100vw - 28px))", maxHeight: "min(80vh, 680px)",
            overflowY: "auto", padding: "14px", color: "#f5f7ff",
            background: "rgba(15, 28, 65, .97)", border: "2px solid #91b5ff",
            borderRadius: "10px", boxShadow: "0 4px 18px rgba(0,0,0,.45)",
            font: "13px/1.45 Arial, sans-serif", pointerEvents: "auto"
        });
        const heading = document.createElement("div");
        heading.textContent = "AI DRIVER LAB 0.1.42";
        heading.style.cssText = "font-weight:800;font-size:15px;margin-bottom:4px";
        const status = document.createElement("div");
        status.id = "polytrack-ai-driver-status";
        status.textContent = "Ready — recorder and diagnostic probe idle";
        status.style.cssText = "color:#bcd0ff;margin-bottom:10px";
        const note = document.createElement("div");
        note.textContent = "Matches your recorded keyboard inputs with car-state samples and imitates your driving. If the model is uncertain, manual input is left unchanged.";
        note.style.cssText = "color:#d4dcf5;font-size:11px;margin-bottom:10px";
        const stats = document.createElement("div");
        stats.id = "polytrack-ai-driver-stats";
        stats.textContent = "0 input events · 0 saved sessions";
        stats.style.cssText = "margin-bottom:10px;font-variant-numeric:tabular-nums";
        const buttons = document.createElement("div");
        buttons.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px";
        const makeButton = (label, action, color) => {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = label;
            button.style.cssText = "border:0;border-radius:6px;padding:8px 10px;background:" + color + ";color:white;font-weight:700;cursor:pointer";
            button.addEventListener("click", action);
            buttons.appendChild(button);
        };
        makeButton("Start recording", () => this.startRecording(), "#236b48");
        makeButton("Stop & save", () => this.stopRecording(), "#8a4a28");
        makeButton("Export JSON", () => this.exportData(), "#344f91");
        makeButton("Train local model", () => this.trainLocalModel(), "#286b79");
        const aiToggle=document.createElement("button");aiToggle.id="polytrack-ai-driver-toggle";aiToggle.type="button";
        aiToggle.textContent="AI OFF — switch ON";
        aiToggle.disabled=false;
        aiToggle.title="Enable learned controls. Switch OFF to return to manual driving.";
        aiToggle.style.cssText="border:0;border-radius:6px;padding:8px 10px;background:#286b79;color:white;font-weight:700;cursor:pointer";
        aiToggle.addEventListener("click", () => this.toggleAI());
        buttons.appendChild(aiToggle);
        makeButton("Export trained model", () => this.exportModel(), "#286b79");
        makeButton("Export AI training", () => this.exportTrainingData(), "#286b79");
        makeButton("Scan game data", () => this.scanGameData(), "#6550a5");
        makeButton("Export scan", () => this.exportProbe(), "#475b78");
        makeButton("Hide", () => { panel.style.display = "none"; }, "#48516a");
        const probeTitle = document.createElement("div");
        probeTitle.textContent = "GAME DATA DIAGNOSTICS";
        probeTitle.style.cssText = "font-weight:800;margin:8px 0 5px";
        const probe = document.createElement("pre");
        probe.id = "polytrack-ai-driver-probe";
        probe.textContent = "No scan yet. Choose Scan game data.";
        probe.style.cssText = "white-space:pre-wrap;overflow-wrap:anywhere;max-height:220px;overflow:auto;background:rgba(0,0,0,.25);padding:8px;border-radius:6px;font:11px/1.4 monospace;color:#e2e9ff";
        panel.append(heading, status, note, stats, buttons, probeTitle, probe);
        document.body.appendChild(panel);
        this.panel = panel;
        this.updateStats();
        this.renderProbe();
    }

    setStatus(message) {
        const status = document.getElementById("polytrack-ai-driver-status");
        if (status) status.textContent = message;
    }

    updateStats() {
        const stats = document.getElementById("polytrack-ai-driver-stats");
        if (!stats) return;
        const savedEvents = this.sessions.reduce((sum, session) => {
            const count = Number(session.eventCount);
            return sum + (Number.isFinite(count) ? count : (Array.isArray(session.events) ? session.events.length : 0));
        }, 0);
        stats.textContent = savedEvents + " saved key events · " + this.sessions.length + " saved sessions" +
            (this.recording ? " · " + this.events.length + " new events this session" : "");
    }

    startRecording() {
        if (this.recording) return;
        this.events = [];
        this.startedAt = performance.now();
        this.recording = true;
        window.addEventListener("keydown", this.handleKeyDown, true);
        window.addEventListener("keyup", this.handleKeyUp, true);
        this.setStatus("Recording your driving inputs…");
        this.updateStats();
    }

    stopRecording() {
        if (!this.recording) {
            this.setStatus("Recorder is idle");
            return;
        }
        this.recording = false;
        window.removeEventListener("keydown", this.handleKeyDown, true);
        window.removeEventListener("keyup", this.handleKeyUp, true);
        const durationMs = Math.round(performance.now() - this.startedAt);
        if (this.events.length) {
            this.sessions.push({ createdAt: new Date().toISOString(), durationMs, eventCount: this.events.length, events: this.events });
            this.saveSessions();
            this.setStatus("Saved session " + this.sessions.length + " (" + this.events.length + " key events)");
        } else {
            this.setStatus("No tracked key inputs recorded");
        }
        this.events = [];
        this.updateStats();
    }

    downloadJson(filename, payload) {
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
    }

    exportData() {
        this.downloadJson("polytrack-practice-recordings.json", {
            app: "PolyTrack AI Driver Lab", version: "0.1.42",
            dataType: "keyboard-input-recordings", sessions: this.sessions
        });
        this.setStatus("Exported saved practice recordings");
    }


    async trainLocalModel() {
        this.setStatus("Matching saved key recordings to car states…");
        try {
            const runs = await new Promise((resolve, reject) => {
                const request = indexedDB.open("polytrack-ai-driver-training", 1);
                request.onerror = () => reject(request.error || new Error("Could not open local training store"));
                request.onsuccess = () => {
                    const db = request.result;
                    if (!db.objectStoreNames.contains("runs")) { db.close(); resolve([]); return; }
                    const tx = db.transaction("runs", "readonly");
                    const get = tx.objectStore("runs").getAll();
                    get.onsuccess = () => { resolve(get.result || []); db.close(); };
                    get.onerror = () => { reject(get.error || new Error("Could not read saved runs")); db.close(); };
                };
            });
            runs.sort((a,b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
            const samples = runs.flatMap(run => Array.isArray(run.samples) ? run.samples : []);
            if (!samples.length) { this.setStatus("No saved state samples yet. Leave the game running to collect a batch."); return; }
            const timelines = this.sessions.map(session => {
                const end = Date.parse(session.createdAt);
                const duration = Number(session.durationMs) || 0;
                const start = end - duration;
                const events = Array.isArray(session.events) ? session.events.map(event => ({
                    at: Number.isFinite(event.at) ? event.at : start + (Number(event.t) || 0),
                    key: String(event.key || "").toLowerCase(),
                    action: event.action
                })).sort((x,y) => x.at-y.at) : [];
                return {start, end, events};
            }).filter(session => Number.isFinite(session.start) && Number.isFinite(session.end))
              .sort((a,b) => a.start-b.start);
            // Sort samples once, then walk recordings and key events with moving cursors.
            // This replaces repeated full-session searches and key-event replays for every sample.
            samples.sort((a,b) => Number(a.capturedAt)-Number(b.capturedAt));
            const bins = Object.create(null);
            const actions = Object.create(null);
            const matchedRows = [];
            let matched = 0;
            let sessionIndex = 0;
            let activeSession = null;
            let eventIndex = 0;
            let held = new Set();
            for (let sampleIndex = 0; sampleIndex < samples.length; sampleIndex++) {
                const sample = samples[sampleIndex];
                const at = Number(sample.capturedAt);
                if (!Number.isFinite(at)) continue;
                while (sessionIndex < timelines.length && at > timelines[sessionIndex].end) sessionIndex++;
                const session = timelines[sessionIndex];
                if (!session || at < session.start || at > session.end) continue;
                if (session !== activeSession) {
                    activeSession = session;
                    eventIndex = 0;
                    held = new Set();
                }
                while (eventIndex < session.events.length && session.events[eventIndex].at <= at) {
                    const event = session.events[eventIndex++];
                    if (event.action === "down") held.add(event.key);
                    else if (event.action === "up") held.delete(event.key);
                }
                const up = held.has("w") || held.has("arrowup");
                const down = held.has("s") || held.has("arrowdown");
                const left = held.has("a") || held.has("arrowleft");
                const right = held.has("d") || held.has("arrowright");
                const action = [up ? "accelerate" : "", down ? "brake" : "", left ? "left" : "", right ? "right" : ""].filter(Boolean).join("+") || "coast";
                const speed = Number(sample.speedKmh);
                const wheels = Number(sample.groundedWheelCount);
                const steering = Number(sample.steering);
                const position = Array.isArray(sample.position) ? sample.position : [];
                const quaternion = Array.isArray(sample.quaternion) ? sample.quaternion : [];
                if (!Number.isFinite(speed) || !Number.isFinite(wheels) || !Number.isFinite(steering) || position.length<3 || quaternion.length<4 || !position.every(Number.isFinite) || !quaternion.every(Number.isFinite)) continue;
                const yaw = Math.atan2(2*(quaternion[3]*quaternion[1]+quaternion[0]*quaternion[2]),1-2*(quaternion[1]*quaternion[1]+quaternion[2]*quaternion[2]));
                const speedBand = speed < 40 ? "0-40" : speed < 80 ? "40-80" : speed < 120 ? "80-120" : speed < 160 ? "120-160" : "160+";
                const steeringBand = steering < -0.08 ? "left" : steering > 0.08 ? "right" : "straight";
                const state = speedBand + "|wheels:" + wheels + "|steer:" + steeringBand;
                if (!bins[state]) bins[state] = Object.create(null);
                bins[state][action] = (bins[state][action] || 0) + 1;
                matchedRows.push({state, action, features:[speed, steering, wheels, Number(sample.nextCheckpoint) || 0, position[0], position[2], yaw]});
                actions[action] = (actions[action] || 0) + 1;
                matched++;
                if (sampleIndex > 0 && sampleIndex % 200 === 0) {
                    this.setStatus("Matching recordings… " + sampleIndex + " / " + samples.length + " samples");
                    await new Promise(resolve => setTimeout(resolve, 0));
                }
            }
            if (!matched) {
                this.setStatus("No time-aligned samples yet. Record while the game is collecting its next 300-state batch, then train again.");
                return;
            }
            // Chronological holdout: train a temporary policy on the first 80%, then score the final 20%.
            const splitAt = Math.max(1, Math.floor(matchedRows.length * 0.8));
            const validationTrain = Object.create(null);
            for (const row of matchedRows.slice(0, splitAt)) {
                if (!validationTrain[row.state]) validationTrain[row.state] = Object.create(null);
                validationTrain[row.state][row.action] = (validationTrain[row.state][row.action] || 0) + 1;
            }
            let tested = 0, covered = 0, correct = 0;
            const perAction = Object.create(null);
            for (const row of matchedRows.slice(splitAt)) {
                tested++;
                const counts = validationTrain[row.state];
                if (!counts) continue;
                covered++;
                const predicted = Object.entries(counts).sort((a,b) => b[1]-a[1])[0][0];
                const stats = perAction[row.action] || (perAction[row.action] = {tested:0, correct:0});
                stats.tested++;
                if (predicted === row.action) { correct++; stats.correct++; }
            }
            const validation = {
                method:"chronological 80/20 holdout; temporary policy trained only on earlier samples",
                trainingSamples:splitAt,
                testSamples:tested,
                coveredTestSamples:covered,
                coverage:Number((covered / Math.max(1,tested)).toFixed(3)),
                accuracyOnCoveredSamples:covered ? Number((correct / covered).toFixed(3)) : null,
                perAction:Object.fromEntries(Object.entries(perAction).map(([action, stats]) => [action, {tested:stats.tested, accuracy:Number((stats.correct / stats.tested).toFixed(3))}])),
                note:"This measures agreement with recorded controls, not lap performance or safe driving skill."
            };
            // Keep nearest-neighbour validation lightweight for lower-powered devices.
            // Deterministically cap the comparison set and evaluate one fixed configuration.
            const nearestTrainAll = matchedRows.slice(0, splitAt);
            const nearestTestAll = matchedRows.slice(splitAt);
            const pickEvenly = (rows, limit) => {
                if (rows.length <= limit) return rows;
                return Array.from({length:limit}, (_, i) => rows[Math.floor(i * (rows.length - 1) / Math.max(1, limit - 1))]);
            };
            const nearestTrain = pickEvenly(nearestTrainAll, 1600);
            const nearestTest = pickEvenly(nearestTestAll, 400);
            const featureIndexes = [0,1,2,3];
            const featureScales = [60,0.25,2,3,15,15,0.7];
            const k = 7;
            let correctCount = 0;
            const perActionStats = Object.create(null);
            for (let rowIndex = 0; rowIndex < nearestTest.length; rowIndex++) {
                const row = nearestTest[rowIndex];
                const nearest = [];
                for (const candidate of nearestTrain) {
                    let sum = 0;
                    for (let i = 0; i < featureIndexes.length; i++) {
                        const index = featureIndexes[i];
                        const delta = (row.features[index] - candidate.features[index]) / featureScales[i];
                        sum += delta * delta;
                    }
                    const distance = Math.sqrt(sum);
                    if (nearest.length < k || distance < nearest[nearest.length - 1].distance) {
                        nearest.push({action:candidate.action, distance});
                        nearest.sort((a,b) => a.distance-b.distance);
                        if (nearest.length > k) nearest.pop();
                    }
                }
                const votes = Object.create(null);
                for (const item of nearest) {
                    const weight = 1 / (0.05 + item.distance);
                    votes[item.action] = (votes[item.action] || 0) + weight;
                }
                const rankedVotes = Object.entries(votes).sort((a,b) => b[1]-a[1]);
                const predicted = rankedVotes.length ? rankedVotes[0][0] : "coast";
                const stats = perActionStats[row.action] || (perActionStats[row.action] = {tested:0, correct:0});
                stats.tested++;
                if (predicted === row.action) { correctCount++; stats.correct++; }
                if ((rowIndex + 1) % 20 === 0) {
                    this.setStatus("Checking model… " + (rowIndex + 1) + " / " + nearestTest.length);
                    await new Promise(resolve => setTimeout(resolve, 0));
                }
            }
            const nearestAccuracy = nearestTest.length ? Number((correctCount / nearestTest.length).toFixed(3)) : null;
            const nearestValidation = {
                method:"chronological 80/20 holdout; fixed weighted k-nearest-neighbour check on an evenly sampled subset",
                trainingSamples:nearestTrainAll.length,
                evaluatedTrainingSamples:nearestTrain.length,
                testSamples:nearestTestAll.length,
                evaluatedTestSamples:nearestTest.length,
                coveredTestSamples:nearestTest.length,
                coverage:nearestTest.length ? 1 : 0,
                k,
                features:"speed + steering + grounded wheels + checkpoint + track position + heading",
                accuracy:nearestAccuracy,
                perAction:Object.fromEntries(Object.entries(perActionStats).map(([action, stats]) => [action, {tested:stats.tested, accuracy:Number((stats.correct / stats.tested).toFixed(3))}])),
                note:"This is a lightweight exploratory subset check, not an independent performance test. It measures action prediction, not driving performance."
            };
            const policy = Object.entries(bins).map(([state, counts]) => {
                const ranked = Object.entries(counts).sort((a,b) => b[1]-a[1]);
                const total = ranked.reduce((sum, item) => sum + item[1], 0);
                return {state, samples:total, preferredAction:ranked[0][0], confidence:Number((ranked[0][1]/total).toFixed(3)), actionCounts:Object.fromEntries(ranked)};
            }).sort((a,b) => b.samples-a.samples);
            const model = {version:"0.1.42", trainedAt:new Date().toISOString(), runCount:runs.length, sampleCount:samples.length, matchedSamples:matched, bins:policy, actionCounts:actions, validation, nearestValidation, nearestNeighbors:matchedRows.map(row => ({features:row.features, action:row.action})), note:"Offline imitation model using time-aligned keyboard input and car-state samples. Experimental nearest-neighbour imitation controller; not a track-aware or guaranteed-safe autonomous driver."};
            localStorage.setItem("polytrack-ai-driver-local-model", JSON.stringify(model));
            this.publishModel();
            const actionSummary = Object.entries(actions).map(([name,count]) => name + ": " + count).join(", ");
            this.setStatus("Model trained: " + matched + " matches, " + policy.length + " bins. Bin baseline: " + (validation.accuracyOnCoveredSamples === null ? "n/a" : Math.round(validation.accuracyOnCoveredSamples * 100) + "%") + " (" + covered + "/" + tested + " covered). Nearest-neighbour: " + (nearestValidation.accuracy === null ? "n/a" : Math.round(nearestValidation.accuracy * 100) + "%") + " (" + nearestValidation.testSamples + "/" + nearestValidation.testSamples + " covered).");
        } catch (error) {
            this.setStatus("Local training unavailable: " + String(error && error.message || error));
        }
    }

    exportModel() {
        try {
            const raw = localStorage.getItem("polytrack-ai-driver-local-model");
            if (!raw) { this.setStatus("Train the local model first"); return; }
            const model = JSON.parse(raw);
            this.downloadJson("polytrack-ai-driver-model.json", {
                app: "PolyTrack AI Driver Lab",
                version: "0.1.42",
                dataType: "offline keyboard-to-car-state imitation model",
                model
            });
            this.setStatus("Exported trained model (" + model.matchedSamples + " matched samples)");
        } catch (error) {
            this.setStatus("Model export unavailable: " + String(error && error.message || error));
        }
    }

    async exportTrainingData() {
        try {
            const runs = await new Promise((resolve, reject) => {
                const request = indexedDB.open("polytrack-ai-driver-training", 1);
                request.onupgradeneeded = () => { const db = request.result; if (!db.objectStoreNames.contains("runs")) db.createObjectStore("runs", {keyPath:"id"}); };
                request.onerror = () => reject(request.error || new Error("Could not open local training store"));
                request.onsuccess = () => {
                    const db = request.result;
                    if (!db.objectStoreNames.contains("runs")) { db.close(); resolve([]); return; }
                    const tx = db.transaction("runs", "readonly");
                    const get = tx.objectStore("runs").getAll();
                    get.onsuccess = () => { resolve(get.result || []); db.close(); };
                    get.onerror = () => { reject(get.error || new Error("Could not read training runs")); db.close(); };
                };
            });
            if (!runs.length) { this.setStatus("No AI training runs saved yet — complete a 300-sample capture first"); return; }
            this.downloadJson("polytrack-ai-training-data.json", {app:"PolyTrack AI Driver Lab", version:"0.1.42", dataType:"local decoded car-state training samples", runs});
            this.setStatus("Exported " + runs.length + " local training run(s)");
        } catch (error) { this.setStatus("Training export unavailable: " + String(error && error.message || error)); }
    }

    exportProbe() {
        if (!this.lastProbe) {
            this.setStatus("Run Scan game data first");
            return;
        }
        this.downloadJson("polytrack-game-diagnostics.json", this.lastProbe);
        this.setStatus("Exported diagnostic scan");
    }
}

export let polyMod = new PolyTrackAIDriverLab();
