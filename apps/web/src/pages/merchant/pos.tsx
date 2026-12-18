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

export default function POS() {
  const [amount, setAmount] = useState('0');
  const [paidAmount, setPaidAmount] = useState<string | null>(null);
  const [offlineQueue, setOfflineQueue] = useState<OfflineTransaction[]>([]);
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
      </div>
    </div>
  );
}
