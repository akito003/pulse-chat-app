/**
 * Verification Suite for Iteration 2:
 * Message Draft Preservation on Failed Send & Flow Control
 */

// Simulated useChatStore sendMessage implementation matching our updated code
function createSimulatedStore(mockApi) {
  let state = {
    selectedUser: { _id: "user_123", fullName: "Jane Doe" },
    messages: [],
  };

  const toasts = [];
  const toastMock = {
    error: (msg) => toasts.push({ type: "error", msg }),
    success: (msg) => toasts.push({ type: "success", msg }),
  };

  const store = {
    getState: () => state,
    toasts,
    sendMessage: async (messageData) => {
      const { selectedUser, messages } = state;
      if (!selectedUser) {
        const errorMsg = "No conversation selected";
        toastMock.error(errorMsg);
        throw new Error(errorMsg);
      }
      try {
        const res = await mockApi.post(`/messages/send/${selectedUser._id}`, messageData);
        state.messages = [...messages, res.data];
        return res.data;
      } catch (error) {
        toastMock.error(error.response?.data?.message || "Failed to send message");
        throw error;
      }
    },
  };

  return store;
}

// Simulated MessageInput component state & handlers matching MessageInput.jsx
function createSimulatedMessageInput(store) {
  let text = "";
  let imagePreview = null;
  let isSending = false;
  let fileInputVal = "";
  let sendCallCount = 0;

  const inputComponent = {
    getState: () => ({ text, imagePreview, isSending, fileInputVal, sendCallCount }),
    setText: (t) => { text = t; },
    setImagePreview: (img) => { imagePreview = img; fileInputVal = img ? "file.png" : ""; },
    handleSendMessage: async () => {
      if (!text.trim() && !imagePreview) return;
      if (isSending) return; // Prevent duplicate send if already in flight

      try {
        isSending = true;
        sendCallCount++;
        await store.sendMessage({
          text: text.trim(),
          image: imagePreview,
        });

        // Clear form only on successful delivery
        text = "";
        imagePreview = null;
        fileInputVal = "";
      } catch (error) {
        // Draft preserved on error
      } finally {
        isSending = false;
      }
    },
  };

  return inputComponent;
}

async function runTests() {
  console.log("=================================================");
  console.log("   PULSE ITERATION 2: DRAFT PRESERVATION TESTS");
  console.log("=================================================\n");

  let passed = 0;
  let failed = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  [PASS] ${message}`);
      passed++;
    } else {
      console.error(`  [FAIL] ${message}`);
      failed++;
    }
  }

  // SCENARIO 1: Normal text message sends successfully and input clears
  console.log("SCENARIO 1: Normal text message sends successfully and input clears");
  {
    const mockApi = {
      post: async (url, data) => ({
        data: { _id: "msg_1", ...data, createdAt: new Date().toISOString() },
      }),
    };
    const store = createSimulatedStore(mockApi);
    const input = createSimulatedMessageInput(store);

    input.setText("Hello Jane!");
    assert(input.getState().text === "Hello Jane!", "Draft text populated");

    await input.handleSendMessage();

    assert(input.getState().text === "", "Input text cleared after successful send");
    assert(store.getState().messages.length === 1, "Message added to store");
    assert(store.getState().messages[0].text === "Hello Jane!", "Message content matches");
  }

  // SCENARIO 2: Image message sends successfully and attachment clears
  console.log("\nSCENARIO 2: Image message sends successfully and attachment clears");
  {
    const mockApi = {
      post: async (url, data) => ({
        data: { _id: "msg_2", ...data, createdAt: new Date().toISOString() },
      }),
    };
    const store = createSimulatedStore(mockApi);
    const input = createSimulatedMessageInput(store);

    input.setText("Check this photo");
    input.setImagePreview("data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==");

    assert(input.getState().imagePreview !== null, "Image attachment populated");

    await input.handleSendMessage();

    assert(input.getState().text === "", "Input text cleared after successful send");
    assert(input.getState().imagePreview === null, "Image preview cleared after successful send");
    assert(input.getState().fileInputVal === "", "File input cleared");
    assert(store.getState().messages.length === 1, "Image message added to store");
  }

  // SCENARIO 3: Failed text message preserves the draft
  console.log("\nSCENARIO 3: Failed text message preserves the draft");
  {
    const mockApi = {
      post: async () => {
        const err = new Error("Network Error");
        err.response = { status: 500, data: { message: "Internal server error" } };
        throw err;
      },
    };
    const store = createSimulatedStore(mockApi);
    const input = createSimulatedMessageInput(store);

    input.setText("Important draft that must not be lost!");

    await input.handleSendMessage();

    assert(
      input.getState().text === "Important draft that must not be lost!",
      "Draft text preserved in input after API failure"
    );
    assert(store.toasts.length === 1, "Toast error displayed to user");
    assert(store.toasts[0].msg === "Internal server error", "Toast shows server error message");
    assert(store.getState().messages.length === 0, "No corrupted message added to messages list");
  }

  // SCENARIO 4: Failed image message preserves text and attachment
  console.log("\nSCENARIO 4: Failed image message preserves text and attachment");
  {
    const mockApi = {
      post: async () => {
        const err = new Error("Cloudinary upload failed");
        err.response = { status: 500, data: { message: "Upload failed" } };
        throw err;
      },
    };
    const store = createSimulatedStore(mockApi);
    const input = createSimulatedMessageInput(store);

    const testImg = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD";
    input.setText("Check this out");
    input.setImagePreview(testImg);

    await input.handleSendMessage();

    assert(input.getState().text === "Check this out", "Draft text preserved after image send failure");
    assert(input.getState().imagePreview === testImg, "Attachment preview preserved after failure");
    assert(store.toasts.length === 1, "Toast error displayed to user");
  }

  // SCENARIO 5: Retrying after failure sends the message successfully
  console.log("\nSCENARIO 5: Retrying after failure sends the message successfully");
  {
    let shouldFail = true;
    const mockApi = {
      post: async (url, data) => {
        if (shouldFail) {
          const err = new Error("Timeout");
          err.response = { status: 504, data: { message: "Gateway Timeout" } };
          throw err;
        }
        return { data: { _id: "msg_retry_success", ...data } };
      },
    };
    const store = createSimulatedStore(mockApi);
    const input = createSimulatedMessageInput(store);

    input.setText("Message to retry");

    // First attempt: Fails
    await input.handleSendMessage();
    assert(input.getState().text === "Message to retry", "Draft kept after 1st attempt fails");

    // Server recovers: User clicks send again without retyping
    shouldFail = false;
    await input.handleSendMessage();

    assert(input.getState().text === "", "Draft cleared after retry succeeds");
    assert(store.getState().messages.length === 1, "Message successfully placed in store");
    assert(store.getState().messages[0]._id === "msg_retry_success", "Sent message id matches");
  }

  // SCENARIO 6: Rapid repeated clicks do not create duplicate messages
  console.log("\nSCENARIO 6: Rapid repeated clicks do not create duplicate messages");
  {
    let resolvePost;
    const mockApi = {
      post: () => new Promise((resolve) => {
        resolvePost = resolve;
      }),
    };
    const store = createSimulatedStore(mockApi);
    const input = createSimulatedMessageInput(store);

    input.setText("Rapid click test");

    // Trigger 4 rapid clicks simultaneously while request is still pending
    const p1 = input.handleSendMessage();
    const p2 = input.handleSendMessage();
    const p3 = input.handleSendMessage();
    const p4 = input.handleSendMessage();

    assert(input.getState().sendCallCount === 1, "Only 1 send operation was initiated; duplicates ignored");

    // Complete the post request
    resolvePost({ data: { _id: "msg_rapid", text: "Rapid click test" } });
    await Promise.all([p1, p2, p3, p4]);

    assert(input.getState().sendCallCount === 1, "Final send call count remains exactly 1");
    assert(store.getState().messages.length === 1, "Only a single message delivered to store");
  }

  console.log("\n=================================================");
  console.log(`TEST SUMMARY: ${passed} Passed, ${failed} Failed`);
  console.log("=================================================");

  if (failed > 0) process.exit(1);
}

runTests();
