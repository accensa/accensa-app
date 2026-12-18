import React, { useState, useEffect } from 'react';
import Head from 'next/head';
import Keypad from '../../../components/pos/Keypad';
import { useOnline } from '@/components/network-status';
import { forceDynamic } from '@/lib/force-dynamic';

interface OfflineTransaction {
  amount: string;
  date: string;
}

export const getServerSideProps = forceDynamic;

type PaymentState = 'idle' | 'pending' | 'paid' | 'failed';

export default function POS() {
  const [amount, setAmount] = useState('0');
  const [paidAmount, setPaidAmount] = useState<string | null>(null);
  const [offlineQueue, setOfflineQueue] = useState<OfflineTransaction[]>([]);
  const [paymentState, setPaymentState] = useState<PaymentState>('idle');
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [lastSubmittedAmount, setLastSubmittedAmount] = useState<string | null>(null);
  // useSyncExternalStore-backed, so the server render and hydration agree
  // (both assume online) and the real value is read on the client.
  const isOnline = useOnline();

  useEffect(() => {
    const handleOnline = () => {
      // Process offline queue when back online
      if (offlineQueue.length > 0) {
        console.log('Processing offline transactions', offlineQueue);
        setOfflineQueue([]);
      }
    };

    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [offlineQueue]);

  const handleInput = (val: string) => {
    setAmount((prev) => (prev === '0' ? val : prev + val));
  };

  const handleClear = () => {
    setAmount('0');
  };

  const submitPayment = (submittedAmount: string) => {
    setPaymentState('pending');
    setPaymentError(null);
    setLastSubmittedAmount(submittedAmount);
    fetch('/api/pos/payments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: submittedAmount }),
    })
      .then(async (response) => {
        if (response.ok) {
          setPaymentState('paid');
          return;
        }
        const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
        setPaymentError(
          typeof body?.error === 'string' && body.error ? body.error : 'Payment failed',
        );
        setPaymentState('failed');
      })
      .catch(() => {
        setPaymentError('Payment failed');
        setPaymentState('failed');
      });
  };

  const handleSubmit = () => {
    const tx = { amount, date: new Date().toISOString() };
    const display = (parseInt(amount) / 100).toFixed(2);
    if (!isOnline) {
      setOfflineQueue((prev) => [...prev, tx]);
      alert('You are offline. Transaction queued.');
    } else {
      alert(`Processing payment for $${display}`);
      void fetch('/api/pos/pay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: display }),
      })
        .then((res) => res.json())
        .then((data: { status?: string }) => {
          if (data?.status === 'paid') setPaidAmount(display);
        })
        .catch(() => {});
    }
    setAmount('0');
  };

  const displayAmount = (parseInt(amount) / 100).toFixed(2);

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col items-center justify-center p-4">
      <Head>
        <title>Accensa POS</title>
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=0"
        />
      </Head>

      <div className="w-full max-w-sm bg-white shadow-lg rounded-xl p-6 flex flex-col items-center">
        {!isOnline && (
          <div className="mb-4 bg-yellow-100 text-yellow-800 px-4 py-2 rounded-full text-sm font-medium">
            Offline Mode ({offlineQueue.length} queued)
          </div>
        )}

        <div className="text-gray-500 mb-2">Total Amount</div>
        <div className="text-5xl font-mono font-bold mb-8 tracking-tighter">${displayAmount}</div>
        {paidAmount && (
          <div className="mb-4 text-emerald-700 font-semibold">Paid: ${paidAmount}</div>
        )}

        <Keypad onInput={handleInput} onClear={handleClear} onSubmit={handleSubmit} />

        {paymentState === 'pending' && (
          <p className="mt-4 text-sm text-gray-600" role="status">
            Payment pending…
          </p>
        )}
        {paymentState === 'paid' && (
          <p className="mt-4 text-sm text-green-700" role="status">
            Payment complete
          </p>
        )}
        {paymentState === 'failed' && (
          <div className="mt-4 space-y-2 text-center" role="alert">
            <p className="text-sm text-red-600">{paymentError ?? 'Payment failed'}</p>
            <button
              type="button"
              onClick={() => {
                if (lastSubmittedAmount) submitPayment(lastSubmittedAmount);
              }}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              Retry
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
