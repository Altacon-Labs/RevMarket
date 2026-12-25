import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {BrowserRouter} from 'react-router-dom';
import {PrivyProvider, usePrivy} from '@privy-io/react-auth';
import App from './App.jsx';
import './index.css';

const privyAppId = import.meta.env.VITE_PRIVY_APP_ID;
const privyConfig = {
	loginMethods: ['email', 'wallet'],
	appearance: {
		theme: 'dark',
		accentColor: '#3698f4',
		landingHeader: 'Sign in to RevMarket',
		loginMessage: 'Use your email or a supported web3 wallet.',
	},
	embeddedWallets: {ethereum: {createOnLogin: 'off'}, solana: {createOnLogin: 'off'}},
};

function AuthenticatedApp() {
	const {ready, authenticated, user, login, logout} = usePrivy();
	return <App privyEnabled ready={ready} authenticated={authenticated} user={user} onLogin={login} onLogout={logout} />;
}

function Root() {
	const e2eAuth = window.__REVMARKET_E2E__?.auth;
	const e2eMode = import.meta.env.VITE_E2E_TEST_MODE === 'true';
	const app = e2eMode
		? <BrowserRouter><App privyEnabled={e2eAuth?.enabled ?? true} ready={e2eAuth?.ready ?? true} authenticated={e2eAuth?.authenticated ?? false} user={e2eAuth?.authenticated === false ? null : {email: {address: 'browser-fixture@revmarket.test'}}} onLogin={() => {window.__REVMARKET_E2E__.appLoginRequests++; e2eAuth?.onLogin?.();}} onLogout={() => {}} /></BrowserRouter>
		: privyAppId
			? <PrivyProvider appId={privyAppId} config={privyConfig}><BrowserRouter><AuthenticatedApp /></BrowserRouter></PrivyProvider>
			: <BrowserRouter><App privyEnabled={false} /></BrowserRouter>;
	return <StrictMode>{app}</StrictMode>;
}

createRoot(document.getElementById('root')).render(<Root />);
