# Pulse — Modern Real-Time Chat Application

**Pulse** is a premium, full-stack real-time messaging application inspired by the fluidity of Apple's iMessage and modern SaaS tools like Linear. Built with a sleek dark aesthetic, responsive mobile/desktop views, live presence, and image sharing.

---

## ✨ Features

- **Authentication & Security**
  - Email/password signup and login with Bcrypt password hashing
  - JWT authentication stored in secure `httpOnly` cookies (XSS & CSRF protected)
  - Protected API routes and protected client-side navigation
  - Session persistence across reloads (`/api/auth/check`)

- **Real-Time Messaging**
  - Powered by **Socket.io** for sub-millisecond two-way message delivery
  - Instant message receiving without page refreshes or polling
  - Optimistic UI updates with auto-scroll to the latest message

- **Live Presence & Status**
  - Real-time online/offline indicator for all users
  - Live count of active contacts in the sidebar
  - Contact filtering ("Show online only" and instant search)

- **Rich Media & Attachments**
  - Image sharing in chat with thumbnail preview and removal
  - Cloudinary integration for cloud-hosted images and avatars
  - In-chat full-size image viewer on click

- **User Profile & Customization**
  - Custom avatar upload to Cloudinary directly from profile settings
  - Account information card with registration date and active status

- **Responsive & Accessible Design**
  - **Desktop**: Split-view layout (searchable contact list + active conversation)
  - **Mobile**: Adaptive single-view navigation with back-to-list action
  - Minimalist dark theme (`#09090b` zinc-950) with subtle indigo accents and glassmorphism

---

## 🛠 Tech Stack

### Frontend
- **Framework**: React 19 + Vite 8
- **Language**: JavaScript (ES Modules, JSX)
- **Styling**: Tailwind CSS v4 + `@tailwindcss/vite`
- **State Management**: Zustand
- **Routing**: React Router v7
- **Icons**: Lucide React
- **Notifications**: React Hot Toast
- **Networking**: Axios (`withCredentials: true`) + Socket.io Client

### Backend
- **Runtime**: Node.js v20+
- **Framework**: Express 5
- **Database**: MongoDB Atlas with Mongoose 9
- **Real-Time**: Socket.io 4
- **Auth**: JSON Web Tokens (JWT) + Bcryptjs
- **Media Storage**: Cloudinary SDK v2
- **CORS**: Configured for `credentials: true` on `http://localhost:5173`

---

## 📁 Project Structure

```
CHAT-APP/
├── backend/
│   ├── src/
│   │   ├── controllers/
│   │   │   ├── auth.controller.js      # Signup, login, logout, profile update, checkAuth
│   │   │   └── message.controller.js   # Sidebar users, message history, send message
│   │   ├── lib/
│   │   │   ├── cloudinary.js           # Cloudinary SDK configuration
│   │   │   ├── db.js                   # Mongoose MongoDB connection
│   │   │   ├── socket.js               # Socket.io HTTP server & user mapping
│   │   │   └── utils.js                # JWT token generator with httpOnly cookie
│   │   ├── middleware/
│   │   │   └── auth.middleware.js     # protectRoute middleware
│   │   ├── models/
│   │   │   ├── message.model.js        # Message schema (sender, receiver, text, image)
│   │   │   └── user.model.js           # User schema (email, fullName, password, profilePic)
│   │   ├── routes/
│   │   │   ├── auth.route.js           # /api/auth routes
│   │   │   └── message.route.js        # /api/messages routes
│   │   └── index.js                    # Server entry point
│   ├── .env.example
│   └── package.json
│
├── frontend/
│   ├── src/
│   │   ├── components/
│   │   │   ├── AuthImagePanel.jsx      # Decorative side panel for auth pages
│   │   │   ├── ChatContainer.jsx       # Main chat viewport with auto-scroll
│   │   │   ├── ChatHeader.jsx          # Header with user status and actions
│   │   │   ├── MessageBubble.jsx       # Message bubble with image & timestamp
│   │   │   ├── MessageInput.jsx        # Composer with image picker & preview
│   │   │   ├── Navbar.jsx              # Top navigation bar
│   │   │   ├── NoChatSelected.jsx      # Empty state hero
│   │   │   ├── Sidebar.jsx             # Contact list with search & online filter
│   │   │   └── SkeletonLoader.jsx      # Skeleton loaders for contacts & messages
│   │   ├── lib/
│   │   │   ├── axios.js                # Axios instance with credentials
│   │   │   └── utils.js                # Time & date formatters
│   │   ├── pages/
│   │   │   ├── HomePage.jsx            # Main app shell (Sidebar + Chat)
│   │   │   ├── LoginPage.jsx           # Sign in page
│   │   │   ├── ProfilePage.jsx         # Profile settings & avatar update
│   │   │   └── SignUpPage.jsx          # Create account page
│   │   ├── store/
│   │   │   ├── useAuthStore.js         # Zustand auth & socket state
│   │   │   └── useChatStore.js         # Zustand messages & contacts state
│   │   ├── App.jsx                     # Root application & routing
│   │   ├── index.css                   # Tailwind v4 import & custom variables
│   │   └── main.jsx                    # React root with BrowserRouter
│   ├── index.html
│   ├── package.json
│   └── vite.config.js
│
├── .gitignore
└── README.md
```

---

## 🚀 Getting Started

### 1. Prerequisites
- [Node.js](https://nodejs.org/) (v18 or higher)
- [MongoDB Atlas](https://www.mongodb.com/cloud/atlas) database or local MongoDB instance
- [Cloudinary](https://cloudinary.com/) account (free tier for image uploads)

---

### 2. Backend Setup

1. Open a terminal and navigate to `backend`:
   ```bash
   cd backend
   ```

2. Install dependencies:
   ```bash
   npm install
   ```

3. Configure environment variables:
   Copy `.env.example` to `.env` (or verify existing `backend/.env`):
   ```env
   MONGODB_URI=mongodb+srv://<username>:<password>@cluster0.mongodb.net/chat_db?retryWrites=true&w=majority
   PORT=5001
   JWT_SECRET=your_secret_key_here
   CLOUDINARY_CLOUD_NAME=your_cloudinary_cloud_name
   CLOUDINARY_API_KEY=your_cloudinary_api_key
   CLOUDINARY_API_SECRET=your_cloudinary_api_secret
   NODE_ENV=development
   ```

4. Start the backend development server:
   ```bash
   npm run dev
   ```
   The server will start on `http://localhost:5001` and connect to MongoDB.

---

### 3. Frontend Setup

1. Open a second terminal and navigate to `frontend`:
   ```bash
   cd frontend
   ```

2. Install dependencies:
   ```bash
   npm install
   ```

3. Start Vite development server:
   ```bash
   npm run dev
   ```
   Open `http://localhost:5173` in your browser.

---

## 🧪 Build & Verification Commands

- **Build Frontend for Production**:
  ```bash
  cd frontend
  npm run build
  ```
  *(Generates optimized static assets in `frontend/dist`)*

- **Verify Backend Syntax**:
  ```bash
  node -c backend/src/index.js
  ```

---

## 🔒 Security Measures

- **No Passwords Exposed**: Passwords hashed with `bcryptjs` (salt rounds: 10) before persisting; stripped from database responses (`.select("-password")`).
- **HttpOnly Cookies**: JWT authentication token stored in an `httpOnly` cookie with `sameSite: strict` to mitigate both XSS and CSRF attacks.
- **Protected Routes**: Backend `protectRoute` middleware verifies and validates token integrity on all non-public endpoints.
- **Upload Constraints**: Front-end checks limit uploads to images under 5MB before transferring base64 payloads to Cloudinary.
