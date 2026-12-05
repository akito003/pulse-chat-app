import React, { useState } from "react";
import { useAuthStore } from "../store/useAuthStore.js";
import { useUser } from "@clerk/react";
import { Camera, Mail, User, Calendar, ShieldCheck, ArrowLeft, Loader2 } from "lucide-react";
import { Link } from "react-router-dom";
import toast from "react-hot-toast";

const ProfilePage = () => {
  const { authUser, isUpdatingProfile, updateProfile } = useAuthStore();
  const { user: clerkUser } = useUser();
  const [selectedImg, setSelectedImg] = useState(null);

  const handleImageUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      toast.error("Please select a valid image file");
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      toast.error("Image size must be less than 5MB");
      return;
    }

    const reader = new FileReader();
    reader.readAsDataURL(file);

    reader.onload = async () => {
      const base64Image = reader.result;
      setSelectedImg(base64Image);
      await updateProfile({ profilePic: base64Image });
    };
  };

  const displayName = clerkUser?.fullName || authUser?.fullName || "Pulse User";
  const displayEmail = clerkUser?.primaryEmailAddress?.emailAddress || authUser?.email || "";

  return (
    <div className="min-h-screen pt-20 pb-10 px-4 bg-zinc-950">
      <div className="max-w-2xl mx-auto space-y-6">
        {/* Top bar with back button */}
        <div className="flex items-center gap-3 mb-2">
          <Link
            to="/"
            className="p-2 rounded-xl bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-white transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
          </Link>
          <div>
            <h1 className="text-xl font-bold text-zinc-100">Profile Settings</h1>
            <p className="text-xs text-zinc-400">
              Manage your profile photo and view account credentials
            </p>
          </div>
        </div>

        {/* Profile Card */}
        <div className="bg-zinc-900/60 border border-zinc-800/80 rounded-2xl p-6 backdrop-blur-sm space-y-6">
          {/* Avatar upload section */}
          <div className="flex flex-col items-center gap-3">
            <div className="relative">
              <img
                src={
                  selectedImg ||
                  authUser?.profilePic ||
                  clerkUser?.imageUrl ||
                  "https://avatar.iran.liara.run/public/boy"
                }
                alt="Profile"
                className="w-28 h-28 rounded-full object-cover border-4 border-zinc-800 shadow-xl"
              />
              <label
                htmlFor="avatar-upload"
                className={`absolute bottom-0 right-0 bg-indigo-600 hover:bg-indigo-500 p-2.5 rounded-full cursor-pointer shadow-md transition-all ${
                  isUpdatingProfile ? "animate-pulse pointer-events-none" : ""
                }`}
              >
                {isUpdatingProfile ? (
                  <Loader2 className="w-4 h-4 text-white animate-spin" />
                ) : (
                  <Camera className="w-4 h-4 text-white" />
                )}
                <input
                  type="file"
                  id="avatar-upload"
                  className="hidden"
                  accept="image/*"
                  onChange={handleImageUpload}
                  disabled={isUpdatingProfile}
                />
              </label>
            </div>
            <p className="text-xs text-zinc-400">
              {isUpdatingProfile
                ? "Uploading image to Cloudinary..."
                : "Click the camera icon to update your photo"}
            </p>
          </div>

          {/* User info details */}
          <div className="space-y-4">
            <div className="space-y-1.5">
              <div className="text-xs text-zinc-400 flex items-center gap-2">
                <User className="w-4 h-4 text-zinc-500" />
                Full Name
              </div>
              <div className="px-4 py-2.5 bg-zinc-950/80 rounded-xl border border-zinc-800 text-sm text-zinc-200">
                {displayName}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs text-zinc-400 flex items-center gap-2">
                <Mail className="w-4 h-4 text-zinc-500" />
                Email Address
              </div>
              <div className="px-4 py-2.5 bg-zinc-950/80 rounded-xl border border-zinc-800 text-sm text-zinc-200">
                {displayEmail}
              </div>
            </div>
          </div>

          {/* Account status info */}
          <div className="pt-4 border-t border-zinc-800/80 grid grid-cols-2 gap-4">
            <div className="p-3 bg-zinc-950/50 rounded-xl border border-zinc-800/50 flex items-center gap-3">
              <Calendar className="w-4 h-4 text-indigo-400" />
              <div>
                <p className="text-[11px] text-zinc-500">Member Since</p>
                <p className="text-xs font-medium text-zinc-200">
                  {authUser?.createdAt?.split("T")[0] || "Recently"}
                </p>
              </div>
            </div>

            <div className="p-3 bg-zinc-950/50 rounded-xl border border-zinc-800/50 flex items-center gap-3">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <div>
                <p className="text-[11px] text-zinc-500">Authentication</p>
                <p className="text-xs font-medium text-emerald-400">Verified (Clerk)</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ProfilePage;
