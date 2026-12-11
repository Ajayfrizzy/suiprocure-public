'use client';

import {IdentityHeader} from '../IdentityHeader';

import { getWallets } from '@wallet-standard/app';
import { useEffect, useRef, useState } from 'react';

import {newOrganizationId, organizationIdPattern} from '../organizationId';
const idError = 'Enter a valid Organization ID in UUIDv7 format.';
class LoginApiError extends Error {}

type Wallet = ReturnType<ReturnType<typeof getWallets>['get']>[number];
type Account = Wallet['accounts'][number];

async function post(path: string, data: object) {
  const response = await fetch('/v1/auth/' + path, {
    method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(data),
  });
  if (!response.ok) {
    const details = await response.json().catch(()=>null);
    if (response.status===400 && details?.code==='FST_ERR_VALIDATION' && /body\/organization\b/.test(details.message))
      throw new LoginApiError(idError);
    const messages:Record<number,string> = {400:'Check the wallet address and Testnet selection.',
      401:'The signature or challenge could not be verified. Sign in again.',
      403:'Sign-in is unavailable from this origin.',429:'Too many attempts. Wait a minute before retrying.',
      503:'The Testnet sign-in service is unavailable.'};
    throw new LoginApiError(messages[response.status] ?? 'The sign-in service could not complete the request.');
  }
  return response;
}

export default function Login() {
  const [wallets, setWallets] = useState<readonly Wallet[]>([]);
  const [organization, setOrganization] = useState('');
  const [status, setStatus] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const [error,setError] = useState('');
  const [verified,setVerified] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const registry = getWallets();
    const refresh = () => setWallets(registry.get().filter(wallet =>
      'sui:signPersonalMessage' in wallet.features && 'standard:connect' in wallet.features));
    refresh();
    const remove = [registry.on('register', refresh), registry.on('unregister', refresh)];
    return () => remove.forEach(unsubscribe => unsubscribe());
  }, []);
  async function login(wallet: Wallet) {
    if (!organizationIdPattern.test(organization)) {
      setError(idError); input.current?.focus(); return;
    }
    setError(''); setVerified('');
    setBusy(true);
    setStatus('Waiting for your wallet.');
    try {
      const connect = wallet.features['standard:connect'] as {connect():Promise<{accounts: readonly Account[]}>};
      const signer = wallet.features['sui:signPersonalMessage'] as {
        signPersonalMessage(input:{account:Account;message:Uint8Array}):Promise<{signature:string}>
      };
      const {accounts} = await connect.connect();
      const account = accounts.find(candidate => candidate.chains.includes('sui:testnet'));
      if (!account) { setStatus('Select a Sui Testnet account in your wallet.'); return; }
      const response = await post('challenge', {organization, wallet:account.address, network:'sui:testnet'});
      const {message,nonce} = await response.json();
      const {signature} = await signer.signPersonalMessage({account,message:new TextEncoder().encode(message)});
      await post('verify',{nonce,signature});
      setVerified(organization);
      setStatus('Wallet signature verified for ' + account.address);
    } catch (failure) {
      if (failure instanceof LoginApiError && failure.message===idError) {
        setError(idError);setStatus('');
      } else if (failure instanceof LoginApiError) setStatus(failure.message);
      else if (failure && typeof failure==='object' && 'code' in failure && failure.code===4001) setStatus('Wallet sign-in canceled.');
      else setStatus('Unable to complete sign-in. Check your wallet and connection.');

    } finally { setBusy(false); }
  }
  return <main className="page identity-page"><IdentityHeader/><div className="identity-panel"><h1>Sign in with your wallet</h1>
    <label>Organization ID <input ref={input} value={organization} disabled={busy} required
      aria-invalid={!!error} aria-describedby={error?'org-help org-error':'org-help'}
      onChange={event=>{setOrganization(event.target.value.trim().toLowerCase());setError('');setVerified('');setStatus('');}}/></label>
    <p id="org-help">Existing members can get their UUIDv7 from their controller or invitation. First-time controllers can generate one here, then sign in and use it to register.</p>
    {error && <p id="org-error" role="alert">{error}</p>}
    <button className="secondary" disabled={busy} onClick={()=>{setOrganization(newOrganizationId());setError('');setVerified('');setStatus('New ID generated. Keep this ID and continue with your controller wallet.');}}>Generate a new organization ID</button>
    {wallets.map((wallet,index) => <button key={index} disabled={busy}
      onClick={() => login(wallet)}>Continue with {wallet.name}</button>)}
    {!wallets.length && <p>Open a compatible Sui wallet to connect.</p>}
    <button className="secondary" disabled={busy} onClick={async () => {
      setBusy(true);
      try { await post('logout', {}); setVerified(''); setStatus('Signed out.'); }
      catch { setStatus('Sign-out could not be confirmed. Try again.'); }
      finally { setBusy(false); }
    }}>Sign out</button>
    <p role="status">{status}</p>
    {verified && <a href={'/registration?organization='+verified}>Continue to organization registration</a>}
    <a href="/organizations">Organization membership</a></div></main>;
}
