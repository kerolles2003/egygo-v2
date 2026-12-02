"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useFormik } from "formik";
import * as Yup from "yup";
import axios from "axios";
import Image from "next/image";
import { FaEye, FaEyeSlash } from "react-icons/fa";
import { useAuth } from "@/app/context/AuthContext";
import modal from "@/app/components/LoginModal.module.css";
import styles from "./reset-password.module.css";

/**
 * /reset-password
 *  - without ?token : ask for the account email -> POST /api/auth/forgot-password
 *  - with ?token=…  : (link from the email) set a new password -> POST /api/auth/reset-password
 * Styled with the login modal's classes so it matches the existing auth UI.
 */
function ResetPasswordContent() {
  const router = useRouter();
  const auth = useAuth();
  const token = useSearchParams().get("token");
  const [serverError, setServerError] = useState(null);
  const [done, setDone] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const goToLogin = () => {
    router.push("/");
    auth?.openLoginModal?.();
  };

  const requestForm = useFormik({
    initialValues: { email: "" },
    validationSchema: Yup.object({
      email: Yup.string().email("Invalid email address").required("Required"),
    }),
    onSubmit: async ({ email }) => {
      setServerError(null);
      try {
        await axios.post("/api/auth/forgot-password", { email });
        setDone(true);
      } catch (err) {
        setServerError(err.response?.data?.message || "Could not send the reset email. Please try again.");
      }
    },
  });

  const resetForm = useFormik({
    initialValues: { newPassword: "", confirmPassword: "" },
    validationSchema: Yup.object({
      newPassword: Yup.string().min(6, "At least 6 characters").required("Required"),
      confirmPassword: Yup.string()
        .oneOf([Yup.ref("newPassword")], "Passwords do not match")
        .required("Required"),
    }),
    onSubmit: async ({ newPassword }) => {
      setServerError(null);
      try {
        await axios.post("/api/auth/reset-password", { token, newPassword });
        setDone(true);
      } catch (err) {
        const msg = err.response?.data?.message;
        setServerError(
          msg === "Invalid token" || msg === "Token expired"
            ? "This reset link is invalid or has expired. Please request a new one."
            : msg || "Could not reset the password. Please try again."
        );
      }
    },
  });

  const form = token ? resetForm : requestForm;

  return (
    <div className={styles.page}>
      <div className={`${modal.modalContainer} ${styles.card}`}>
        <div className={modal.imageSection}>
          <div className={modal.imageOverlay}></div>
          <div className={modal.imageContent}>
            <Image src="/images/logo.ico" alt="EgyGo Logo" width={120} height={120} />
            <p>Explore the beauty of Egypt, plan your trip with ease.</p>
          </div>
        </div>

        <div className={modal.formSection}>
          <h2 className={modal.heading}>{token ? "Set a new password" : "Forgot password"}</h2>
          <p className={modal.subHeading}>
            {token
              ? "Choose a new password for your account"
              : "Enter your email and we'll send you a reset link"}
          </p>

          {done ? (
            <div className={modal.form}>
              <div className={styles.success}>
                {token
                  ? "Your password has been changed. You can now log in with your new password."
                  : "If an account exists for this email, a password reset link has been sent. The link is valid for 1 hour."}
              </div>
              <button type="button" className={modal.loginBtn} style={{ background: "#d2a16e" }} onClick={goToLogin}>
                Back to log in
              </button>
            </div>
          ) : (
            <form className={modal.form} onSubmit={form.handleSubmit} noValidate>
              {token ? (
                ["newPassword", "confirmPassword"].map((name) => (
                  <div className={modal.inputGroup} key={name}>
                    <label className={modal.label}>
                      {name === "newPassword" ? "New password *" : "Confirm new password *"}
                    </label>
                    <div className={modal.inputWrapper}>
                      <input
                        name={name}
                        type={showPassword ? "text" : "password"}
                        placeholder="**********"
                        className={modal.input}
                        value={resetForm.values[name]}
                        onChange={resetForm.handleChange}
                        onBlur={resetForm.handleBlur}
                      />
                      {name === "newPassword" && (
                        <button type="button" className={modal.passwordToggle} onClick={() => setShowPassword(!showPassword)}>
                          {showPassword ? <FaEyeSlash /> : <FaEye />}
                        </button>
                      )}
                    </div>
                    {resetForm.touched[name] && resetForm.errors[name] && (
                      <span className={modal.error}>{resetForm.errors[name]}</span>
                    )}
                  </div>
                ))
              ) : (
                <div className={modal.inputGroup}>
                  <label className={modal.label}>Email Address *</label>
                  <div className={modal.inputWrapper}>
                    <input
                      name="email"
                      type="email"
                      placeholder="name@example.com"
                      className={modal.input}
                      value={requestForm.values.email}
                      onChange={requestForm.handleChange}
                      onBlur={requestForm.handleBlur}
                    />
                  </div>
                  {requestForm.touched.email && requestForm.errors.email && (
                    <span className={modal.error}>{requestForm.errors.email}</span>
                  )}
                </div>
              )}

              {serverError && <div className={modal.serverError}>{serverError}</div>}

              <button
                type="submit"
                className={modal.loginBtn}
                disabled={form.isSubmitting}
                style={{ background: "#d2a16e" }}
              >
                {form.isSubmitting
                  ? token ? "Saving..." : "Sending..."
                  : token ? "Reset password" : "Send reset link"}
              </button>

              <p className={modal.registerLink}>
                Remembered it?
                <button type="button" onClick={goToLogin}>Back to log in</button>
              </p>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

export default function ResetPasswordPage() {
  // useSearchParams() requires a Suspense boundary in the App Router
  return (
    <Suspense fallback={null}>
      <ResetPasswordContent />
    </Suspense>
  );
}
