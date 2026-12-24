/**
 * Zero-dependency ES2024/ES2025 compatibility polyfills for pdfjs-dist v6+
 * on older Android browsers (Chrome < 140, Android WebView, Samsung Internet).
 *
 * Safe to run in both main-thread (`window`) and Web Worker (`self`) realms.
 */

type HexUint8Array = Uint8Array & {
  toHex?: () => string;
  toBase64?: () => string;
};

type HexUint8ArrayConstructor = Uint8ArrayConstructor & {
  fromHex?: (input: string) => Uint8Array;
};

type PromiseWithTry = PromiseConstructor & {
  try?: <T>(fn: (...args: unknown[]) => T | PromiseLike<T>, ...args: unknown[]) => Promise<T>;
};

type UrlWithParse = typeof URL & {
  parse?: (url: string | URL, base?: string | URL) => URL | null;
};

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function encodeBytesToBase64(bytes: Uint8Array): string {
  let result = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const a = bytes[i] ?? 0;
    const b = i + 1 < len ? bytes[i + 1] ?? 0 : 0;
    const c = i + 2 < len ? bytes[i + 2] ?? 0 : 0;
    const triple = (a << 16) | (b << 8) | c;
    result += BASE64_CHARS[(triple >> 18) & 63];
    result += BASE64_CHARS[(triple >> 12) & 63];
    result += i + 1 < len ? BASE64_CHARS[(triple >> 6) & 63] : "=";
    result += i + 2 < len ? BASE64_CHARS[triple & 63] : "=";
  }
  return result;
}

/**
 * Idempotently installs missing ES2024/ES2025 methods required by pdfjs-dist v6+:
 * - Uint8Array.prototype.toHex
 * - Uint8Array.fromHex
 * - Uint8Array.prototype.toBase64
 * - Promise.try
 * - URL.parse
 */
export function installPdfJsPolyfills(target: typeof globalThis = globalThis): void {
  if (!target) return;

  const Uint8Ctor = target.Uint8Array as HexUint8ArrayConstructor | undefined;
  if (Uint8Ctor?.prototype) {
    const proto = Uint8Ctor.prototype as HexUint8Array;

    if (typeof proto.toHex !== "function") {
      Object.defineProperty(proto, "toHex", {
        value: function toHex(this: Uint8Array): string {
          let hex = "";
          for (let i = 0; i < this.length; i += 1) {
            hex += (this[i] ?? 0).toString(16).padStart(2, "0");
          }
          return hex;
        },
        writable: true,
        configurable: true,
      });
    }

    if (typeof proto.toBase64 !== "function") {
      Object.defineProperty(proto, "toBase64", {
        value: function toBase64(this: Uint8Array): string {
          return encodeBytesToBase64(this);
        },
        writable: true,
        configurable: true,
      });
    }

    if (typeof Uint8Ctor.fromHex !== "function") {
      Object.defineProperty(Uint8Ctor, "fromHex", {
        value: function fromHex(input: string): Uint8Array {
          if (typeof input !== "string") {
            throw new TypeError("Uint8Array.fromHex requires a string argument.");
          }
          if (input.length % 2 !== 0) {
            throw new SyntaxError("Invalid hex string length for Uint8Array.fromHex.");
          }
          const out = new Uint8Ctor(input.length / 2);
          for (let i = 0; i < input.length; i += 2) {
            const hi = parseInt(input[i] ?? "", 16);
            const lo = parseInt(input[i + 1] ?? "", 16);
            if (Number.isNaN(hi) || Number.isNaN(lo)) {
              throw new SyntaxError("Invalid hex character in Uint8Array.fromHex.");
            }
            out[i / 2] = (hi << 4) | lo;
          }
          return out;
        },
        writable: true,
        configurable: true,
      });
    }
  }

  const PromiseCtor = target.Promise as PromiseWithTry | undefined;
  if (PromiseCtor && typeof PromiseCtor.try !== "function") {
    Object.defineProperty(PromiseCtor, "try", {
      value: function promiseTry<T>(
        fn: (...args: unknown[]) => T | PromiseLike<T>,
        ...args: unknown[]
      ): Promise<T> {
        return new PromiseCtor<T>((resolve, reject) => {
          try {
            resolve(fn(...args));
          } catch (err) {
            reject(err);
          }
        });
      },
      writable: true,
      configurable: true,
    });
  }

  const UrlCtor = target.URL as UrlWithParse | undefined;
  if (UrlCtor && typeof UrlCtor.parse !== "function") {
    Object.defineProperty(UrlCtor, "parse", {
      value: function urlParse(url: string | URL, base?: string | URL): URL | null {
        try {
          return base !== undefined ? new UrlCtor(url, base) : new UrlCtor(url);
        } catch {
          return null;
        }
      },
      writable: true,
      configurable: true,
    });
  }
}

/**
 * Standalone JS source executed inside the isolated PDF.js module Web Worker
 * BEFORE importing `pdf.worker.min.mjs`.
 */
export const PDF_WORKER_POLYFILL_SOURCE = `
(function(g){
  var B64="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  var U=g.Uint8Array;
  if(U&&U.prototype){
    if(typeof U.prototype.toHex!=="function"){
      Object.defineProperty(U.prototype,"toHex",{
        value:function(){var h="";for(var i=0;i<this.length;i++){h+=this[i].toString(16).padStart(2,"0");}return h;},
        writable:true,configurable:true
      });
    }
    if(typeof U.prototype.toBase64!=="function"){
      Object.defineProperty(U.prototype,"toBase64",{
        value:function(){
          var r="",l=this.length;
          for(var i=0;i<l;i+=3){
            var a=this[i],b=i+1<l?this[i+1]:0,c=i+2<l?this[i+2]:0,t=(a<<16)|(b<<8)|c;
            r+=B64[(t>>18)&63]+B64[(t>>12)&63]+(i+1<l?B64[(t>>6)&63]:"=")+(i+2<l?B64[t&63]:"=");
          }
          return r;
        },
        writable:true,configurable:true
      });
    }
    if(typeof U.fromHex!=="function"){
      Object.defineProperty(U,"fromHex",{
        value:function(s){
          if(typeof s!=="string")throw new TypeError("Uint8Array.fromHex requires a string argument.");
          if(s.length%2!==0)throw new SyntaxError("Invalid hex string length for Uint8Array.fromHex.");
          var o=new U(s.length/2);
          for(var i=0;i<s.length;i+=2){
            var hi=parseInt(s[i],16),lo=parseInt(s[i+1],16);
            if(isNaN(hi)||isNaN(lo))throw new SyntaxError("Invalid hex character in Uint8Array.fromHex.");
            o[i/2]=(hi<<4)|lo;
          }
          return o;
        },
        writable:true,configurable:true
      });
    }
  }
  var P=g.Promise;
  if(P&&typeof P.try!=="function"){
    Object.defineProperty(P,"try",{
      value:function(fn){
        var args=Array.prototype.slice.call(arguments,1);
        return new P(function(res,rej){try{res(fn.apply(void 0,args));}catch(e){rej(e);}});
      },
      writable:true,configurable:true
    });
  }
  var L=g.URL;
  if(L&&typeof L.parse!=="function"){
    Object.defineProperty(L,"parse",{
      value:function(u,b){try{return b!==void 0?new L(u,b):new L(u);}catch(_){return null;}},
      writable:true,configurable:true
    });
  }
})(typeof self!=="undefined"?self:globalThis);
`.trim();

let cachedBlobUrl: string | null = null;
let cachedWorkerSourceUrl: string | null = null;

/**
 * Wraps the given legacy PDF.js worker module URL in a cached Blob module worker
 * that installs ES2024/ES2025 polyfills inside the isolated Worker realm first.
 */
export function getPolyfilledPdfWorkerBlobUrl(workerModuleUrl: string): string | null {
  if (
    typeof window === "undefined" ||
    typeof Blob === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return null;
  }
  if (cachedBlobUrl && cachedWorkerSourceUrl === workerModuleUrl) {
    return cachedBlobUrl;
  }
  if (cachedBlobUrl) {
    revokePolyfilledPdfWorkerBlobUrl();
  }
  const wrapperCode = `${PDF_WORKER_POLYFILL_SOURCE}\nawait import(${JSON.stringify(workerModuleUrl)});\n`;
  const blob = new Blob([wrapperCode], { type: "text/javascript" });
  cachedBlobUrl = URL.createObjectURL(blob);
  cachedWorkerSourceUrl = workerModuleUrl;
  return cachedBlobUrl;
}

export function revokePolyfilledPdfWorkerBlobUrl(): void {
  if (cachedBlobUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    try {
      URL.revokeObjectURL(cachedBlobUrl);
    } catch {
      // Ignore revoke errors during teardown
    }
  }
  cachedBlobUrl = null;
  cachedWorkerSourceUrl = null;
}

/**
 * Detects PDF.js worker startup or ES2025 compatibility failures that should trigger
 * the single-attempt polyfilled main-thread fake-worker fallback.
 */
export function isPdfWorkerCompatError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /toHex|fromHex|toBase64|Promise\.try|URL\.parse|worker|importScripts|dynamically imported module|Setting up fake worker/i.test(
    msg
  );
}
