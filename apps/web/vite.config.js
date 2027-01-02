import { defineConfig } from 'vite';
import { resolve } from 'path';


export default defineConfig({
  root: __dirname,
  server: {
    port: 5173,

    cors: true,
  },
  build: {
    outDir: 'dist',
    rollupOptions: {
      input: {
        index: resolve(__dirname, 'index.html'),
        landing: resolve(__dirname, 'landingpage.html'),
        terms: resolve(__dirname, 'terms.html'),
        privacy: resolve(__dirname, 'privacy.html'),
        auth: resolve(__dirname, 'auth.html'),
        profile: resolve(__dirname, 'profile.html'),
        wallet: resolve(__dirname, 'wallet.html'),
        marketplace: resolve(__dirname, 'marketplace.html'),
        seller: resolve(__dirname, 'seller-dashboard.html'),
        bills: resolve(__dirname, 'bills.html'),
        food: resolve(__dirname, 'food.html'),
        travel: resolve(__dirname, 'travel.html'),
        foodVendor: resolve(__dirname, 'food-vendor-dashboard.html'),
        ride: resolve(__dirname, 'ride.html'),
        rideActive: resolve(__dirname, 'ride-active.html'),
        rideRating: resolve(__dirname, 'ride-rating.html'),
        care: resolve(__dirname, 'care.html'),
        careProvider: resolve(__dirname, 'care-provider.html'),
        driver: resolve(__dirname, 'driver.html'),
        driverSignup: resolve(__dirname, 'driver-signup.html'),
        directories: resolve(__dirname, 'directories.html'),
        haven: resolve(__dirname, 'haven.html'),
        logistics: resolve(__dirname, 'logistics-dashboard.html'),
        kyc: resolve(__dirname, 'kyc.html'),
      },
    },
  },
});
