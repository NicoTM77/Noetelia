throw new Error("PROBE (not for merge): vite build must fail");
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({ plugins: [react()] });
