// Demo uploads stay in this browser tab.
const files={};
export function getStorage(){return {}}
export function ref(s,p){return {p}}
export async function uploadBytes(r,b){files[r.p]=URL.createObjectURL(b)}
export async function getDownloadURL(r){return files[r.p]||''}
export async function deleteObject(r){delete files[r.p]}
