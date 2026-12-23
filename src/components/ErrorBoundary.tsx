"use client";

import React from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { normalizeError } from "@/lib/errors";

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    // Log details for diagnostics but do not expose raw internal errors to UI.
    console.error("Application error boundary caught:", normalizeError(error).message);
    return {
      hasError: true,
      message: "An unexpected application error occurred.",
    };
  }

  componentDidCatch(error: unknown): void {
    console.error("Application error:", normalizeError(error).message);
  }

  private handleReset = (): void => {
    // A full reload is the only reliable way to remount the failed tree.
    if (typeof window !== "undefined") {
      window.location.reload();
    } else {
      this.setState({ hasError: false, message: "" });
    }
  };

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-slate-950 p-6 text-slate-100">
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-xl">
            <div className="mb-4 flex items-center gap-3 text-amber-400">
              <AlertTriangle className="h-6 w-6 shrink-0" />
              <h2 className="text-lg font-semibold">Something went wrong</h2>
            </div>
            <p className="mb-6 text-sm text-slate-300">
              {this.state.message || "An unexpected application error occurred."}
            </p>
            <button
              type="button"
              onClick={this.handleReset}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-500"
            >
              <RotateCcw className="h-4 w-4" />
              Try again
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
