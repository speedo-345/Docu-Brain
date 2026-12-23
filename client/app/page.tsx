'use client';

import { useEffect, useState } from 'react';
import { isAxiosError } from 'axios';
import Image from 'next/image';
import { Eye, EyeOff } from 'lucide-react';
import Link from 'next/link';
import { authService } from '@/services/authService';
import { docsService } from '@/services/docsService';
import { resolveInitialSessionRoute } from '@/lib/sessionAuth';

import { useRouter } from 'next/navigation';


export default function LoginPage() {
  const router = useRouter()
  const [showPassword, setShowPassword] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token) return;

    let cancelled = false;
    void resolveInitialSessionRoute({
      token,
      getDocuments: () => docsService.getMyDocuments(),
      clearSession: () => {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
      },
    }).then((result) => {
      if (cancelled) return;
      if (result.status === 'redirect' && result.path) {
        router.push(result.path);
      } else if (result.status === 'network-error') {
        setError('Unable to reach the server right now. Please try again in a moment.');
      }
    });

    return () => {
      cancelled = true;
    };
  }, [router]);



  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError(null);
    try {
      const response = await authService.login({ email, password });
      
      localStorage.setItem('token', response.token);
      localStorage.setItem('user', JSON.stringify(response));
      const docs=await docsService.getMyDocuments();
      if(docs.length==0){
        router.push('/upload')
      }
      else{
        const lastDoc = docs[0];
        router.push(`/viewer?docId=${lastDoc._id}&file=${encodeURIComponent(lastDoc.filename)}`);
      }

    } catch (err: unknown) {
      setError((isAxiosError(err) && err.response?.data?.error) || 'Login failed')
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="relative min-h-screen w-full overflow-hidden flex items-center justify-center">
      {/* Background */}
      <div className="absolute inset-0 bg-background pointer-events-none" />

      {/* Content */}
      <div className="relative z-10 w-full max-w-sm px-4 sm:px-0">
        {/* Logo/Title Area */}
        <div className="mb-8 text-center">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-[#2f2f2f] border border-white/10 mb-4 overflow-hidden">
            <Image src="/favicon.ico" alt="DocuBrain Logo" width={28} height={28} className="w-7 h-7 object-contain" />
          </div>
          <h1 className="text-3xl font-semibold tracking-tight mb-1.5 text-foreground">
            DocuBrain
          </h1>
          <p className="text-foreground-secondary text-sm">Sign in to analyze your documents</p>
        </div>

        {/* Form Card */}
        <div className="bg-[#171717] border border-white/10 p-7 rounded-2xl space-y-5 animate-fadeInUp">
          <form onSubmit={handleLogin} className="space-y-4">
            {error && (
              <div role="alert" className="bg-red-500/10 border border-red-500/40 text-red-300 text-sm p-3 rounded-lg text-center">
                {error}
              </div>
            )}
            
            {/* Email Field */}
            <div className="space-y-2">
              <label htmlFor="email" className="block text-sm font-medium text-foreground">
                Email Address
              </label>
              <input
                id="email"
                type="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="w-full px-4 py-3 rounded-lg glass-dark text-foreground placeholder-gray-600 focus-glow transition-all"
              />
            </div>

            {/* Password Field */}
            <div className="space-y-2">
              <label htmlFor="password" className="block text-sm font-medium text-foreground">
                Password
              </label>
              <div className="relative">
                <input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  className="w-full px-4 py-3 rounded-lg glass-dark text-foreground placeholder-gray-600 focus-glow transition-all pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-foreground-secondary hover:text-foreground transition-colors"
                >
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            </div>

            {/* Remember Me */}
            <div className="flex items-center gap-2">
              <input
                id="remember"
                type="checkbox"
                className="w-4 h-4 rounded cursor-pointer accent-white"
              />
              <label htmlFor="remember" className="text-sm text-foreground-secondary cursor-pointer">
                Remember me
              </label>
            </div>

            {/* Login Button */}
            <button
              type="submit"
              disabled={isLoading}
              className="w-full py-2.5 px-4 rounded-full font-medium bg-[#ececec] text-[#171717] hover:bg-white transition-colors duration-150 disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {isLoading ? (
                <>
                  <div className="w-4 h-4 border-2 border-transparent border-t-black rounded-full animate-spin" />
                  <span>Signing in...</span>
                </>
              ) : (
                'Sign In'
              )}
            </button>
          </form>

          {/* Divider */}
          <div className="relative">
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-white/10" />
            </div>
            <div className="relative flex justify-center text-sm">
              <span className="px-2 bg-transparent text-foreground-tertiary">or</span>
            </div>
          </div>

          {/* Demo Mode
          <button
            type="button"
            onClick={() => {
              setIsLoading(true);
              setTimeout(() => {
                window.location.href = '/upload';
              }, 300);
            }}
            className="w-full py-3 px-4 rounded-lg font-semibold text-foreground glass hover:bg-white/10 transition-all duration-200 hover:scale-[1.02]"
          >
            Try Demo
          </button> */}
        </div>

        {/* Sign Up Link */}
        <div className="mt-6 text-center text-foreground-secondary">
          <span>Don&apos;t have an account? </span>
          <Link
            href="/register" className="text-white hover:text-white/80 font-semibold transition-colors underline underline-offset-2">
            Sign up
          </Link>
        </div>


      </div>
    </div>
  );
}
