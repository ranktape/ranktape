/**
 * Is there a graphics card? Without one a browser may still say yes to 3D and draw it with the processor: two
 * pictures a second, and the page stands still meanwhile. Virtual machines, remote desktops, some old laptops
 * and most robots that photograph pages are like that. They get a picture instead.
 */
const BY_HAND = /swiftshader|llvmpipe|softpipe|software|basic render/i;

/** Does this name stand for the processor doing it all? */
export const drawsByHand = (name: string): boolean => BY_HAND.test(name);

export function withoutCard(gl: WebGL2RenderingContext): boolean {
  const name = String(gl.getParameter(gl.RENDERER));
  if (drawsByHand(name)) return true;
  // Firefox says the name at once, the others only when asked for more. (Asking Firefox for more fills its
  // console with a warning.)
  const more = /webkit/i.test(name) ? gl.getExtension('WEBGL_debug_renderer_info') : null;
  return more ? drawsByHand(String(gl.getParameter(more.UNMASKED_RENDERER_WEBGL))) : false;
}

let known: boolean | null = null;
/** For a scene that has no canvas yet. */
export function hasCard(): boolean {
  if (known !== null) return known;
  const gl = document.createElement('canvas').getContext('webgl2');
  known = gl ? !withoutCard(gl) : false;
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
  return known;
}
