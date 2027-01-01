const BY_HAND = /swiftshader|llvmpipe|softpipe|software|basic render/i;

export const drawsByHand = (name: string): boolean => BY_HAND.test(name);

export function withoutCard(gl: WebGL2RenderingContext): boolean {
  const name = String(gl.getParameter(gl.RENDERER));
  if (drawsByHand(name)) return true;
  const more = /webkit/i.test(name) ? gl.getExtension('WEBGL_debug_renderer_info') : null;
  return more ? drawsByHand(String(gl.getParameter(more.UNMASKED_RENDERER_WEBGL))) : false;
}

let known: boolean | null = null;
export function hasCard(): boolean {
  if (known !== null) return known;
  const gl = document.createElement('canvas').getContext('webgl2');
  known = gl ? !withoutCard(gl) : false;
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
  return known;
}
