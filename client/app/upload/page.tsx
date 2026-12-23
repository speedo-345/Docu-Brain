'use client';

import { useState } from 'react';
import { Upload, FileText, X, Loader } from 'lucide-react';
import Link from 'next/link';
import { docsService } from '@/services/docsService';
import { getUploadErrorMessage } from '@/lib/uploadError';
import { useRouter } from 'next/navigation';


const cloudDemo = process.env.NEXT_PUBLIC_CLOUD_DEMO === 'true';
const maxUploadMb = cloudDemo ? 4 : 10;

export default function UploadPage() {

  const router = useRouter();

  const [dragActive, setDragActive] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setDragActive(true);
    } else if (e.type === 'dragleave') {
      setDragActive(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      setSelectedFile(e.dataTransfer.files[0]);
      setUploadError(null);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      setSelectedFile(e.target.files[0]);
      setUploadError(null);
    }
  };

  const handleUpload = async () => {
    if (!selectedFile || isUploading) return;
    if (selectedFile.size > maxUploadMb * 1024 * 1024) { setUploadError("File exceeds the upload limit."); return; }

    setIsUploading(true);
    setUploadError(null);

    try {
      const data = await docsService.uploadDocument(selectedFile);
      const finalDocName = data.filename ?? selectedFile.name;
      const displayName = data.originalName ?? selectedFile.name;

      if (!data.docId) {
        console.error("Document Id is not found\n");
        setIsUploading(false);
        setUploadError("Upload failed — no document ID returned.");
        return;
      }

      // Go straight to the viewer — vectorization happens in background
      router.push(`/viewer?docId=${data.docId}&file=${encodeURIComponent(finalDocName)}&name=${encodeURIComponent(displayName)}`);

    } catch (error) {
      setIsUploading(false);
      console.error("Upload failed");
      setUploadError(getUploadErrorMessage(error));
    }
  };

  const clearFile = () => {
    setSelectedFile(null);
    setIsUploading(false);
    setUploadError(null);
  };

  return (
    <div className="relative min-h-screen w-full overflow-hidden flex flex-col items-center justify-center p-4">
      {/* Background */}
      <div className="absolute inset-0 bg-background pointer-events-none" />

      {/* Header */}
      <div className="relative z-20 w-full max-w-2xl mb-10 flex items-center justify-between gap-4">
        <Link
          href="/"
          className="flex items-center gap-1.5 text-sm text-foreground-secondary hover:text-foreground transition-colors px-3 py-2 rounded-lg hover:bg-[#2f2f2f]"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
          </svg>
          <span>Back</span>
        </Link>
        <h1 className="text-xl font-semibold text-foreground">Upload PDF</h1>
        <Link href="/rooms" className="rounded-lg px-3 py-2 text-sm text-foreground-secondary hover:text-foreground hover:bg-[#2f2f2f] transition-colors">Rooms</Link>
      </div>

      {/* Main Content */}
      <div className="relative z-10 w-full max-w-2xl">
        {!selectedFile ? (
          // Upload Zone
          <div
            onDragEnter={handleDrag}
            onDragLeave={handleDrag}
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDrop={handleDrop}
            className={`glass-glow p-12 rounded-xl border-2 transition-all duration-300 cursor-pointer ${dragActive
              ? 'border-white/60 bg-white/[0.06]'
              : 'border-white/10 hover:border-white/25'
              } animate-fadeInUp`}
          >
            <div className="flex flex-col items-center justify-center gap-6">
              {/* Upload Icon */}
              <div className="relative">
                <div className="w-20 h-20 glass rounded-xl flex items-center justify-center">
                  <Upload size={40} className="text-white" />
                </div>
                {dragActive && (
                  <div className="absolute inset-0 w-20 h-20 glass rounded-xl animate-pulse" />
                )}
              </div>

              {/* Text */}
              <div className="text-center">
                <h2 className="text-xl font-semibold text-foreground mb-1.5">Drop your document here</h2>
                <p className="text-sm text-foreground-secondary mb-1">or browse from your computer</p>
                <p className="text-xs text-foreground-tertiary">PDF, DOCX, TXT, PPTX · up to {maxUploadMb} MB (no OCR)</p>
              </div>

              {/* File Input */}
              <input
                type="file"
                id="file-input"
                className="hidden"
                onChange={handleFileChange}
                accept=".pdf,.docx,.txt,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,application/vnd.openxmlformats-officedocument.presentationml.presentation"
              />
              <label
                htmlFor="file-input"
                className="px-6 py-2.5 rounded-full text-sm font-medium bg-[#ececec] text-[#171717] hover:bg-white transition-colors duration-150 cursor-pointer"
              >
                Choose File
              </label>
            </div>
          </div>
        ) : (
          // File Selected
          <div className="space-y-6 animate-fadeInUp">
            {/* File Card */}
            <div className="glass-glow p-6 rounded-xl flex items-center justify-between">
              <div className="flex items-center gap-4 flex-1">
                <div className="w-14 h-14 glass rounded-xl flex items-center justify-center">
                  <FileText size={28} className="text-white" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-foreground truncate">{selectedFile.name}</p>
                  <p className="text-sm text-foreground-secondary">
                    {(selectedFile.size / 1024 / 1024).toFixed(2)} MB
                  </p>
                </div>
              </div>

              {!isUploading && (
                <button
                  type="button"
                  onClick={clearFile}
                  aria-label="Remove selected file"
                  className="p-2 hover:bg-[#3a3a3a] rounded-lg text-foreground-secondary hover:text-foreground transition-colors"
                >
                  <X size={18} />
                </button>
              )}
            </div>

            {/* Action Buttons */}
            {uploadError && (
              <div
                role="alert"
                className="bg-red-500/10 border border-red-500/50 text-red-400 text-sm p-3 rounded-lg"
              >
                {uploadError}
              </div>
            )}
            {!isUploading ? (
              <div className="flex gap-4">
                <button
                  onClick={handleUpload}
                  className="flex-1 py-3 px-4 rounded-lg font-semibold bg-white text-black hover:bg-white/90 hover:shadow-lg hover:shadow-white/10 transition-all duration-200 hover:scale-[1.02]"
                >
                  Upload &amp; Analyze
                </button>
                <button
                  onClick={clearFile}
                  className="flex-1 py-3 px-4 rounded-lg font-semibold text-foreground glass hover:bg-white/10 transition-all duration-200 hover:scale-[1.02]"
                >
                  Choose Different
                </button>
              </div>
            ) : (
              <div className="glass p-4 rounded-lg border border-white/20 flex items-center gap-3">
                <Loader size={20} className="text-white flex-shrink-0 animate-spin" />
                <div>
                  <p className="text-sm font-semibold text-white">Uploading your document...</p>
                  <p className="text-xs text-foreground-secondary">You&apos;ll be redirected to the viewer shortly</p>
                </div>
              </div>
            )}
          </div>
        )}

            {/* Info Cards */}
        <div className="mt-8 grid grid-cols-1 md:grid-cols-3 gap-3">
          {[
            { title: 'Text-Based PDFs', description: `Up to ${maxUploadMb} MB, ${cloudDemo ? 200 : 500} pages, with selectable text` },
            { title: 'Cited Answers', description: 'Jump directly to source pages from every reply' },
            { title: 'Private Library', description: 'Documents and chats stay scoped to your account' },
          ].map((card, i) => (
            <div
              key={i}
              className="bg-[#171717] border border-white/10 p-4 rounded-xl animate-fadeInUp"
              style={{ animationDelay: `${(i + 1) * 50}ms` }}
            >
              <h3 className="text-sm font-medium text-foreground mb-1">{card.title}</h3>
              <p className="text-xs text-foreground-secondary">{card.description}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
