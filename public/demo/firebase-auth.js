// Demo sign-in: always signed in as the demo admin, coach or member (switch with the bar at the top).
const ROLES={admin:{uid:'demo-admin',email:'alex.a@example.com',displayName:'Alex A (demo admin)'},coach:{uid:'demo-coach',email:'jordan.h@example.com',displayName:'Jordan H (demo coach)'},member:{uid:'demo-member',email:'sam.p@example.com',displayName:'Sam P (demo member)'}};
let role='admin';try{role=localStorage.getItem('vrcDemoRole')||'admin'}catch(e){}
const user={...(ROLES[role]||ROLES.admin),emailVerified:true,getIdToken:async()=>'demo'};
export function getAuth(){return {currentUser:user}}
export class GoogleAuthProvider{}
export function onAuthStateChanged(a,cb){setTimeout(()=>cb(user),0);return()=>{}}
export async function signInWithPopup(){return {user}}
export async function signOut(){location.href=location.pathname}   // leaving the demo = back to the real portal
export async function sendSignInLinkToEmail(){}
export function isSignInWithEmailLink(){return false}
export async function signInWithEmailLink(){}
