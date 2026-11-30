// Cloudflare Pages Function: /lib/<version>/distros/<image> (the library's own copy) with HTTP Range support (see server/image-range.ts).
import { imageOptions, serveImage, serveImageHead } from "../../../../server/image-range";

export const onRequestGet = serveImage;
export const onRequestHead = serveImageHead;
export const onRequestOptions = imageOptions;
